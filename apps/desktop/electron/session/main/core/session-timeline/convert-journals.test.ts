import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ folds: 0, verdict: null as null | Promise<{ same: true }>, sessions: [] as string[] }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./session-rows', () => ({ readSessionRow: (id: string) => ({ id }), locateRow: () => ({ supported: false }) }));
vi.mock('../sessions/session-journal', () => ({
  journalConversion: async () => ({ v1: 'v1', size: 1, base: 'base', work: '/nonexistent/convert-journals-test', src: 0 }),
  journalsToConvert: async () => state.sessions,
  switchToBase: async () => true,
  deleteV1: async () => undefined,
  keepV1: async () => undefined,
}));
vi.mock('./record-timeline', () => ({ convertJournalInFold: () => { state.folds += 1; return state.verdict; } }));

const { convertJournalOnce, convertJournalsInBackground } = await import('./convert-journals');

beforeEach(() => { state.folds = 0; state.verdict = null; state.sessions = []; });

// @@@convert-before-fold: the timeline's open and the background pass ask for the same session's conversion; it runs once.
it('converts a session once when its timeline and the background pass ask for it at the same time', async () => {
  let done!: () => void;
  state.verdict = new Promise((resolve) => { done = () => resolve({ same: true }); });
  state.sessions = ['S'];
  const opening = convertJournalOnce('S');
  const background = convertJournalsInBackground(new AbortController().signal);
  await vi.waitFor(() => expect(state.folds).toBe(1));
  done();
  await expect(opening).resolves.toBe('converted');
  await background;
  expect(state.folds).toBe(1);
});
