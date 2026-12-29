import { expect, it, vi } from 'vitest';

// The terminal's intake on Windows, on any machine: paths are read as Windows reads them, the session's row is in memory.
vi.mock('node:path', async (original) => { const { win32 } = await original<typeof import('node:path')>(); return { ...win32, default: win32 }; });
const state = vi.hoisted(() => ({ row: { provider: 'codex', projectId: 'p', config: {} as { nativeRecord?: unknown } }, emit: vi.fn() }));
vi.mock('drizzle-orm', () => ({ eq: () => null }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('@main/db/client', () => ({ db: {
  select: () => ({ from: () => ({ where: () => ({ get: () => state.row }) }) }),
  update: () => ({ set: (next: object) => ({ where: () => ({ run: () => { Object.assign(state.row, next); } }) }) }),
} }));
vi.mock('@main/lib/events', () => ({ events: { emit: state.emit } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn() } }));
const { recordSessionRecordLocation } = await import('./session-record-location');

// @@@one-file-one-path: Codex names the rollout it resumes in the verbatim form; the record did not move.
it.each([
  ['a drive', '\\\\?\\C:\\Users\\g', 'C:\\Users\\g'],
  ['a network share', '\\\\?\\UNC\\server\\share', '\\\\server\\share'],
  // A volume with no drive letter has no plain form: kept as named.
  ['a volume', '\\\\?\\Volume{0a}', '\\\\?\\Volume{0a}'],
])('a rollout reported in the verbatim form is the one reported plainly: %s', (_, verbatim, plain) => {
  state.row.config = {}; state.emit.mockClear();
  const file = '\\.codex\\sessions\\2026\\12\\26\\rollout-2026-12-26T12-52-15-T.jsonl';
  recordSessionRecordLocation('S', 'codex', 'T', plain + file);
  recordSessionRecordLocation('S', 'codex', 'T', verbatim + file);
  expect(state.row.config.nativeRecord).toEqual({ providerSessionId: 'T', path: plain + file });
  expect(state.emit).toHaveBeenCalledTimes(1);
});
