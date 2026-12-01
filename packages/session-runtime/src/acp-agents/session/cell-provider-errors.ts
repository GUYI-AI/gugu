export function isUnsupportedSessionClose(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (candidate.code === -32601) return true;
  const message = typeof candidate.message === 'string' ? candidate.message : String(error);
  return /method not found/i.test(message) && /session\/close/.test(message);
}

export function isInvalidToken(error: { message?: string; cause?: { message?: string } }): boolean {
  return /\binvalid token\b/i.test(`${error.message ?? ''} ${error.cause?.message ?? ''}`);
}
