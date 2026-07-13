import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_FLOW_MAX_CONCURRENT_JOBS,
  DEFAULT_FLOW_PROXY_HOST,
  DEFAULT_FLOW_PROXY_PORT,
} from '../../src/flow/flow-proxy-server.js';

function parsePort(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolvePath(projectRoot, value, fallback) {
  return path.resolve(projectRoot, value || fallback);
}

export function resolveFlowDesktopSettings({
  env = process.env,
  projectRoot = process.cwd(),
} = {}) {
  return {
    host: env.GOOGLE_FLOW_PROXY_HOST || DEFAULT_FLOW_PROXY_HOST,
    port: parsePort(env.GOOGLE_FLOW_PROXY_PORT, DEFAULT_FLOW_PROXY_PORT),
    token: env.GOOGLE_FLOW_PROXY_TOKEN || 'flow-local-dev',
    maxConcurrentJobs: parsePort(env.GOOGLE_FLOW_MAX_CONCURRENT_JOBS, DEFAULT_FLOW_MAX_CONCURRENT_JOBS),
    profileDir: resolvePath(projectRoot, env.GOOGLE_FLOW_PROFILE_DIR, 'profiles/google-flow-default-chrome'),
    downloadsDir: resolvePath(projectRoot, env.GOOGLE_FLOW_DOWNLOADS_DIR, path.join(os.homedir(), 'Downloads')),
    outputDir: resolvePath(projectRoot, env.GOOGLE_FLOW_OUTPUT_DIR, 'output/google-flow'),
    keepOpen: env.GOOGLE_FLOW_KEEP_OPEN !== 'false',
  };
}

export function buildFlowProxyEnv(settings) {
  return {
    GOOGLE_FLOW_PROXY_HOST: settings.host,
    GOOGLE_FLOW_PROXY_PORT: String(settings.port),
    GOOGLE_FLOW_PROXY_TOKEN: settings.token,
    GOOGLE_FLOW_MAX_CONCURRENT_JOBS: String(settings.maxConcurrentJobs),
    GOOGLE_FLOW_PROFILE_DIR: settings.profileDir,
    GOOGLE_FLOW_DOWNLOADS_DIR: settings.downloadsDir,
    GOOGLE_FLOW_OUTPUT_DIR: settings.outputDir,
    GOOGLE_FLOW_KEEP_OPEN: settings.keepOpen ? 'true' : 'false',
  };
}

export default {
  buildFlowProxyEnv,
  resolveFlowDesktopSettings,
};
