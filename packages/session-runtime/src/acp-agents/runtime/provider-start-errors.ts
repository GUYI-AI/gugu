import { isAcpAuthRequired, isCodexRefreshTokenRevoked, isCodexRoutingRefused } from '@gugu/session-core/acp';
import { toSerializedError } from '@gugu/session-shared';

export function isAuthRequiredError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const value = error as { code?: unknown; data?: unknown; cause?: unknown };
  const cause = toSerializedError(error);
  if (isAcpAuthRequired(value) || isCodexRefreshTokenRevoked(cause) || isCodexRoutingRefused(cause)) return true;
  return isAuthRequiredError(value.cause);
}

export function toProviderSerializedError(error: unknown) {
  if (typeof error === 'object' && error !== null) {
    const value = error as { code?: unknown; name?: unknown; message?: unknown; stack?: unknown };
    if (typeof value.message === 'string') {
      const message =
        typeof value.code === 'number' ? `${value.code}: ${value.message}` : value.message;
      return {
        name: typeof value.name === 'string' ? value.name : 'ProviderError',
        message,
        ...(typeof value.stack === 'string' ? { stack: value.stack } : {}),
      };
    }
  }
  return toSerializedError(error);
}
