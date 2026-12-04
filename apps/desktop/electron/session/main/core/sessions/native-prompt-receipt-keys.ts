import type { HostPrompt } from '@gugu/session-core/acp/native-prompt';

export const nativePromptKey = (sessionId: string, digest: string) => `native-prompt:${sessionId}:${digest}`;
export const nativePromptSearchPrefix = (sessionId: string) => `native-prompt-search:${encodeURIComponent(sessionId)}:`;
export const promptTurnKey = (sessionId: string, digest: string) => `native-prompt-turn:${sessionId}:${digest}`;
export const nativePromptTurnKey = (sessionId: string, nativeId: string) => `native-prompt-turn-id:${sessionId}:${nativeId}`;

/** Older receipts keep the original words without files or annotations. */
export function decodeNativePromptReceipt(value: string): HostPrompt | null {
  const kept = JSON.parse(value) as string | HostPrompt | null;
  return typeof kept === 'string' ? { text: kept } : kept;
}
