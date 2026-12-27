import { describe, expect, it, vi } from 'vitest';
import { agentCapabilitiesChangedChannel } from '@shared/core/agents/agentEvents';
import { installedEffortCapability, installedPersistentModel, listedEffortCapability } from './installed-effort';

const emit = vi.hoisted(() => vi.fn());
vi.mock('@main/lib/events', () => ({ events: { emit } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

const codex = { kind: 'selectable' as const, effortOptions: { high: { name: 'High', description: '' } }, declaredOnlyOptions: { persistent: { name: 'Persistent', description: '' } } };
const table = (...efforts: string[]) => async () => JSON.stringify({ models: [{ supported_reasoning_levels: efforts.map((effort) => ({ effort })) }] });
const declared = async (version: string, read: () => Promise<string>, path: string | null = '/bin/codex') =>
  Object.keys((await installedEffortCapability('codex', codex, { path, version }, read)).declaredOnlyOptions!);

describe('declared-only levels of the installed codex', () => {
  it('keeps the ones its own model table names', async () => {
    expect(await declared('new', table('high', 'persistent'))).toEqual(['persistent']);
    expect(await declared('old', table('high', 'ultra'))).toEqual([]);
  });

  it('offers none when codex is absent', async () => {
    expect(await declared('absent', table('persistent'), null)).toEqual([]);
  });

  it('asks a binary that failed once more at the next launch, once for all of them and waited for by none', async () => {
    let answer!: (value: string) => void;
    const read = vi.fn((): Promise<string> => Promise.reject(new Error('spawn failed')));
    expect(await declared('broken', read)).toEqual([]);
    // A list only shows what is known.
    expect(Object.keys((await listedEffortCapability('codex', codex, { path: '/bin/codex', version: 'broken' }, read, async () => true))
      .declaredOnlyOptions!)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);

    read.mockImplementation(() => new Promise<string>((resolve) => { answer = resolve; }));
    emit.mockClear();
    // Three launches together, none of them held by the read they started.
    expect(await Promise.all([declared('broken', read), declared('broken', read), declared('broken', read)])).toEqual([[], [], []]);
    expect(read).toHaveBeenCalledTimes(2);
    answer(await table('persistent')());
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(agentCapabilitiesChangedChannel, { providerId: 'codex' }));
    expect(await declared('broken', read)).toEqual(['persistent']);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('holds its callers for ten seconds between them, and takes an answer that comes later', async () => {
    vi.useFakeTimers();
    try {
      let answer!: (value: string) => void;
      const read = vi.fn(() => new Promise<string>((resolve) => { answer = resolve; }));
      const first = declared('late', read);
      await vi.advanceTimersByTimeAsync(9_000);
      let second: string[] | undefined;
      void declared('late', read).then((levels) => { second = levels; });
      await vi.advanceTimersByTimeAsync(1_000);
      // The second came nine seconds in and is let go with the first, not ten seconds after it arrived.
      expect([await first, second]).toEqual([[], []]);
      expect(await declared('late', read)).toEqual([]);
      emit.mockClear();
      answer(await table('persistent')());
      await vi.advanceTimersByTimeAsync(0);
      expect(emit).toHaveBeenCalledWith(agentCapabilitiesChangedChannel, { providerId: 'codex' });
      expect(await declared('late', read)).toEqual(['persistent']);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the agent list from waiting unless a saved model has Persistent, and says when the table arrives', async () => {
    let answer!: (value: string) => void;
    const slow = () => new Promise<string>((resolve) => { answer = resolve; });
    const listed = async (saved: boolean) => Object.keys((await listedEffortCapability(
      'codex', codex, { path: '/bin/codex', version: 'slow' }, slow, async () => saved)).declaredOnlyOptions!);
    emit.mockClear();
    expect(await listed(false)).toEqual([]);
    const waiting = listed(true);
    await Promise.resolve();
    expect(emit).not.toHaveBeenCalled();
    answer(await table('persistent')());
    expect(await waiting).toEqual(['persistent']);
    expect(emit).toHaveBeenCalledWith(agentCapabilitiesChangedChannel, { providerId: 'codex' });
    expect(await listed(false)).toEqual(['persistent']);
  });
});

it('checks the exact installed model while sharing the CLI read with custom connections', async () => {
  const binary = { path: '/bin/codex', version: 'platform' };
  const read = vi.fn(async () => JSON.stringify({ models: [
    { slug: 'gpt-6.3-astra', supported_reasoning_levels: [{ effort: 'persistent' }] },
    { slug: 'other', supported_reasoning_levels: [{ effort: 'high' }] },
  ] }));
  expect(await installedPersistentModel('other', binary, read)).toBe(false);
  expect(await installedPersistentModel('gpt-6.3-astra-alias', binary, read)).toBe(false);
  expect(await installedPersistentModel('gpt-6.3-astra', binary, read)).toBe(true);
  expect(await declared('platform', read)).toEqual(['persistent']);
  expect(read).toHaveBeenCalledTimes(1);
});
