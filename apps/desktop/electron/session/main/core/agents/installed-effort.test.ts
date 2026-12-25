import { describe, expect, it } from 'vitest';
import { installedEffortCapability } from './installed-effort';

const codex = { kind: 'selectable' as const, effortOptions: { high: { name: 'High', description: '' } }, declaredOnlyOptions: { persistent: { name: 'Persistent', description: '' } } };
const table = (...efforts: string[]) => async () => JSON.stringify({ models: [{ supported_reasoning_levels: efforts.map((effort) => ({ effort })) }] });
const declared = async (version: string, read: () => Promise<string>, path: string | null = '/bin/codex') =>
  Object.keys((await installedEffortCapability('codex', codex, { path, version }, read)).declaredOnlyOptions!);

describe('declared-only levels of the installed codex', () => {
  it('keeps the ones its own model table names', async () => {
    expect(await declared('new', table('high', 'persistent'))).toEqual(['persistent']);
    expect(await declared('old', table('high', 'ultra'))).toEqual([]);
  });

  it('offers none when codex is absent or cannot be asked, and asks again after a failure', async () => {
    expect(await declared('absent', table('persistent'), null)).toEqual([]);
    expect(await declared('broken', async () => { throw new Error('spawn failed'); })).toEqual([]);
    expect(await declared('broken', table('persistent'))).toEqual(['persistent']);
  });
});
