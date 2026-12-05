import { normalizeModelBaseUrl } from '@gugu/session-core/models/custom-model';

/** A lone OpenAI version suffix is presentation only; provider-specific paths remain visible. */
export function displayModelAddress(value: string): string {
  try {
    const url = new URL(value);
    return /^\/v1\/?$/.test(url.pathname) ? value.replace(/\/v1\/?$/, '') : value;
  } catch { return value; }
}

/** An unchecked, manually entered OpenAI host still needs the API version root. */
export function uncheckedOpenAiAddress(value: string): string {
  const normalized = normalizeModelBaseUrl(value);
  return new URL(normalized).pathname === '/' ? `${normalized}/v1` : normalized;
}
