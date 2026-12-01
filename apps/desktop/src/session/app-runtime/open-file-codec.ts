import { WORKSPACE_TEXT_MAX_BYTES } from '@gugu/core/shared/workspaceUpload.mjs';
import { guguError } from './host';

/** Why a JSON file's `edit(old, new)` changed nothing, in the words its text file's edit uses. */
export function jsonEditRefusal(body: { error?: string; message?: string }): Error {
  if (body.error === 'content-changed') return guguError('content-changed', 'old is not in the file (it changed, or it does not match exactly)', { reason: 'old-not-found' });
  if (body.error === 'ambiguous') return guguError('ambiguous', 'old matches more than once; include more context', { reason: 'old-matches-many' });
  if (body.error === 'too-large') return guguError('too-large', `the edit would take the file past ${WORKSPACE_TEXT_MAX_BYTES} bytes; nothing was changed`);
  return guguError('invalid', `the edit would not leave a JSON object (${body.message ?? body.error}); nothing was changed`);
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * JSON with every object's keys in one order: two replicas holding the same data read the same, whatever order their
 * keys arrived in (a replica rebuilt from an update integrates them by client, not by time — 摩擦单 F71).
 */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

/** The smallest single replacement that turns `before` into `after`. */
export function diffOnce(before: string, after: string): { at: number; removed: string; inserted: string } | null {
  if (before === after) return null;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let endB = before.length;
  let endA = after.length;
  while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) {
    endB -= 1;
    endA -= 1;
  }
  return { at: start, removed: before.slice(start, endB), inserted: after.slice(start, endA) };
}
