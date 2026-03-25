export class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
    this.code = 'UNAUTHORIZED';
    this.statusCode = 401;
  }
}

export { UnauthorizedError as AuthError };

export function parseBearerToken(header) {
  if (typeof header !== 'string') {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    return null;
  }

  return match[1].trim() || null;
}

export function tokenAllowed(token, allowedTokens) {
  if (!token) {
    return false;
  }

  const normalizedTokens = allowedTokens instanceof Set ? allowedTokens : new Set(allowedTokens ?? []);
  return normalizedTokens.has(token);
}

export function requireAuth(req, allowedTokens) {
  const headers = req?.headers || {};
  const header = headers.authorization ?? headers.Authorization;
  const token = parseBearerToken(header);

  if (!token) {
    throw new UnauthorizedError('Unauthorized: bearer token required');
  }

  if (!tokenAllowed(token, allowedTokens)) {
    throw new UnauthorizedError('Unauthorized: bearer token is not allowed');
  }

  return token;
}

export default {
  AuthError: UnauthorizedError,
  UnauthorizedError,
  parseBearerToken,
  tokenAllowed,
  requireAuth,
};
