import { describe, expect, it, vi } from 'vitest';
import { agentCapabilitiesChangedChannel } from '@shared/core/agents/agentEvents';
import { installedEffortCapability, listedEffortCapability } from './installed-effort';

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

  it('offers none when codex is absent or cannot be asked, and asks again only for another version', async () => {
    expect(await declared('absent', table('persistent'), null)).toEqual([]);
    const broken = vi.fn(async (): Promise<string> => { throw new Error('spawn failed'); });
    expect(await declared('broken', broken)).toEqual([]);
    expect(await declared('broken', broken)).toEqual([]);
    expect(broken).toHaveBeenCalledTimes(1);
    expect(await declared('repaired', table('persistent'))).toEqual(['persistent']);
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
