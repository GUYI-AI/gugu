import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import type { SerializedError } from '@gugu/session-shared';

// DSH 0.2.2-rc.5: this precise route's missing-key error arrives as a JSON-RPC internal error after the send.
const LEGACY_MISSING_KEY = /^(?:Internal error: )?turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY\b/;

export function normalizeDshPromptError(cause: SerializedError): SerializedError {
  const data = cause.data && typeof cause.data === 'object' && !Array.isArray(cause.data)
    ? cause.data as Readonly<Record<string, unknown>> : null;
  const kind = [data?.code, data?.errorKind, data?.errorType, cause.code].find(value => typeof value === 'string');
  const missing = kind !== undefined ? kind === 'MISSING_CREDENTIAL'
    : cause.code === -32603
      && [cause.message, data?.message, data?.details].some(value => typeof value === 'string' && LEGACY_MISSING_KEY.test(value));
  if (!missing) return cause;
  // Keep neither the provider's raw data nor a stack carrying it. This is not an ACP sign-in failure.
  return { name: 'RequestError', code: -32603, message: guguCatalogReasonCode('key-missing') };
}
