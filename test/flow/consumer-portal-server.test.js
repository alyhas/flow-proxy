import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

async function loadConsumerPortalModule() {
  try {
    return await import('../../src/flow/consumer-portal-server.js');
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      return {};
    }

    throw error;
  }
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function jsonResponse(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

test('Flow consumer portal serves the external API demo page', async () => {
  const { createFlowConsumerPortalHandler } = await loadConsumerPortalModule();

  assert.equal(typeof createFlowConsumerPortalHandler, 'function');

  const app = await listen(createFlowConsumerPortalHandler({
    fetchImpl: async () => new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  }));

  try {
    const response = await fetch(`${app.baseUrl}/`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Google Flow External Consumer Portal/);
    assert.match(html, /value="veo3\.1-fast"/);
    assert.match(html, /value="omni-flash"/);
  } finally {
    await app.close();
  }
});

test('Flow consumer portal uploads an image and forwards a model-aware request to the proxy', async () => {
  const { createFlowConsumerPortalHandler } = await loadConsumerPortalModule();

  assert.equal(typeof createFlowConsumerPortalHandler, 'function');

  const proxyCalls = [];
  const proxy = await listen(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      jsonResponse(res, 200, { status: 'ok', service: 'google-flow-proxy' });
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/flow/videos/from-image') {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      proxyCalls.push({
        authorization: req.headers.authorization,
        body,
      });
      jsonResponse(res, 202, {
        id: 'flow_portal_test',
        object: 'flow.generation.job',
        status: 'running',
        request: body,
      });
      return;
    }

    jsonResponse(res, 404, { error: { code: 'NOT_FOUND' } });
  });
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-consumer-portal-'));
  const portal = await listen(createFlowConsumerPortalHandler({
    flowProxyBaseUrl: proxy.baseUrl,
    flowProxyToken: 'flow-token',
    uploadDir,
  }));

  try {
    const form = new FormData();
    form.set('prompt', 'make a premium vertical product clip');
    form.set('model', 'omni-flash');
    form.set('image', new Blob([Buffer.from('fake image bytes')], { type: 'image/jpeg' }), 'product shot.jpg');

    const response = await fetch(`${portal.baseUrl}/portal/flow/videos/from-image`, {
      method: 'POST',
      body: form,
    });
    const body = await response.json();

    assert.equal(response.status, 202);
    assert.equal(body.id, 'flow_portal_test');
    assert.equal(body.portal.requestedModel, 'omni-flash');
    assert.match(body.portal.uploadedImagePath, /product-shot\.jpg$/);
    assert.equal(proxyCalls.length, 1);
    assert.equal(proxyCalls[0].authorization, 'Bearer flow-token');
    assert.equal(proxyCalls[0].body.prompt, 'make a premium vertical product clip');
    assert.equal(proxyCalls[0].body.model, 'omni-flash');
    assert.equal(proxyCalls[0].body.imagePath, body.portal.uploadedImagePath);
    assert.equal(await fs.readFile(body.portal.uploadedImagePath, 'utf8'), 'fake image bytes');
  } finally {
    await portal.close();
    await proxy.close();
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test('Flow consumer portal polls Flow proxy jobs through the portal route', async () => {
  const { createFlowConsumerPortalHandler } = await loadConsumerPortalModule();

  assert.equal(typeof createFlowConsumerPortalHandler, 'function');

  const proxy = await listen(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/flow/jobs/flow_poll_test') {
      assert.equal(req.headers.authorization, 'Bearer flow-token');
      jsonResponse(res, 200, {
        id: 'flow_poll_test',
        object: 'flow.generation.job',
        status: 'completed',
      });
      return;
    }

    jsonResponse(res, 404, { error: { code: 'NOT_FOUND' } });
  });
  const portal = await listen(createFlowConsumerPortalHandler({
    flowProxyBaseUrl: proxy.baseUrl,
    flowProxyToken: 'flow-token',
  }));

  try {
    const response = await fetch(`${portal.baseUrl}/portal/flow/jobs/flow_poll_test`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.id, 'flow_poll_test');
    assert.equal(body.status, 'completed');
  } finally {
    await portal.close();
    await proxy.close();
  }
});
