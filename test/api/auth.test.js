import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBearerToken, requireAuth, tokenAllowed } from '../../src/api/auth.js';

test('parseBearerToken extracts bearer token', () => {
  assert.equal(parseBearerToken('Bearer abc123'), 'abc123');
  assert.equal(parseBearerToken('bearer spaced-token'), 'spaced-token');
});

test('parseBearerToken rejects malformed authorization headers', () => {
  assert.equal(parseBearerToken(undefined), null);
  assert.equal(parseBearerToken('Basic abc123'), null);
  assert.equal(parseBearerToken('Bearer    '), null);
});

test('tokenAllowed rejects unknown token', () => {
  assert.equal(tokenAllowed('bad', new Set(['good'])), false);
  assert.equal(tokenAllowed('good', new Set(['good'])), true);
});

test('requireAuth rejects missing bearer token', () => {
  assert.throws(
    () => requireAuth({ headers: {} }, new Set(['good'])),
    (error) => {
      assert.equal(error.name, 'UnauthorizedError');
      assert.equal(error.code, 'UNAUTHORIZED');
      assert.equal(error.statusCode, 401);
      assert.match(error.message, /bearer token/i);
      return true;
    },
  );
});

test('requireAuth returns the validated token', () => {
  const token = requireAuth({
    headers: {
      authorization: 'Bearer good',
    },
  }, new Set(['good']));

  assert.equal(token, 'good');
});

test('requireAuth rejects invalid bearer token', () => {
  assert.throws(
    () => requireAuth({ headers: { authorization: 'Bearer bad' } }, new Set(['good'])),
    (error) => {
      assert.equal(error.name, 'UnauthorizedError');
      assert.equal(error.code, 'UNAUTHORIZED');
      assert.equal(error.statusCode, 401);
      assert.match(error.message, /unauthorized/i);
      return true;
    },
  );
});
