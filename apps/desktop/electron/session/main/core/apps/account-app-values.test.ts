import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountValuesMachine } from './account-app-values';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { createAccountValues } = await import('./account-app-values');

/** Two computers of one person, sharing the account's rows; `changed` stands for the broadcast that reaches the other. */
let rows: Record<string, Record<string, unknown>>;
let online: boolean;
let warnings: string[];

function computer(apps: Record<string, string | null> = { notes: 'user-1/notes', other: 'user-1/other', nameless: null }) {
  const machine: AccountValuesMachine = {
    appKey: (appId) => apps[appId] ?? null,
    account: async () => ({
      read: async (scope) => {
        if (!online) throw new Error('offline');
        return structuredClone(rows[scope] ?? {});
      },
      write: async (scope, edit) => { rows[scope] = structuredClone(edit(structuredClone(rows[scope] ?? {}))); },
    }),
    warn: (message) => warnings.push(message),
  };
  return createAccountValues(machine);
}

function page(pageId: number, extensionId = 'notes') {
  const heard: [string, unknown][] = [];
  return { caller: { pageId, extensionId, hear: (event: unknown) => { const { key, value } = event as { key: string; value: unknown }; heard.push([key, value]); } }, heard };
}

beforeEach(() => { rows = {}; online = true; warnings = []; });

describe('gugu.account', () => {
  it('keeps a value for the App on every computer, and null removes it', async () => {
    const [desk, server] = [computer(), computer()];
    await desk.set('notes', 'front', { id: 'device:desk' });
    expect(await server.get('notes', 'front')).toEqual({ id: 'device:desk' });
    expect(Object.keys(rows)).toEqual(['app:user-1/notes']);
    await server.set('notes', 'front', null);
    expect(await desk.get('notes', 'front')).toBeNull();
    expect(rows['app:user-1/notes']).toEqual({});
  });

  it('gives an App only its own values, and no key finds what an object merely inherits', async () => {
    const desk = computer();
    await desk.set('notes', 'front', 'desk');
    expect(await desk.get('other', 'front')).toBeNull();
    expect(await desk.get('notes', 'constructor')).toBeNull();
  });

  it('refuses a key, a value or a total past what it holds, and an App nothing names', async () => {
    const desk = computer();
    await expect(desk.set('notes', '__proto__', 1)).rejects.toMatchObject({ code: 'invalid' });
    await expect(desk.set('notes', 'a b', 1)).rejects.toMatchObject({ code: 'invalid' });
    await expect(desk.set('notes', 'front', undefined)).rejects.toMatchObject({ code: 'invalid' });
    await expect(desk.set('notes', 'big', 'x'.repeat(5000))).rejects.toMatchObject({ code: 'too-large' });
    for (const n of [1, 2, 3, 4]) await desk.set('notes', `k${n}`, 'x'.repeat(4000));
    await expect(desk.set('notes', 'k5', 'x'.repeat(4000))).rejects.toMatchObject({ code: 'too-large' });
    // Removing still works when nothing more fits.
    await desk.set('notes', 'k1', null);
    await expect(desk.get('nameless', 'front')).rejects.toMatchObject({ code: 'denied' });
  });

  it('keeps every one of an App\'s writes made at once', async () => {
    const desk = computer();
    await Promise.all(['a', 'b', 'c'].map((key) => desk.set('notes', key, key)));
    expect(rows['app:user-1/notes']).toEqual({ a: 'a', b: 'b', c: 'c' });
  });

  it('tells a watcher the value now, each change, and nothing when it did not move', async () => {
    const [desk, server] = [computer(), computer()];
    const watching = page(-1);
    await server.watch(watching.caller, 'front', true);
    expect(watching.heard).toEqual([['front', null]]);

    await desk.set('notes', 'front', 'desk');
    await server.changed('app:user-1/notes');
    await desk.set('notes', 'unrelated', 1);
    await server.changed('app:user-1/notes');
    await server.changed('app:user-1/other');

    expect(watching.heard).toEqual([['front', null], ['front', 'desk']]);
  });

  it('reads again when the topic is joined again, after a change it did not hear', async () => {
    const [desk, server] = [computer(), computer()];
    const watching = page(-1);
    await server.watch(watching.caller, 'front', true);
    online = false;
    await server.changed();
    expect(warnings).toHaveLength(1);
    online = true;
    await desk.set('notes', 'front', 'desk');
    await server.changed();
    expect(watching.heard.at(-1)).toEqual(['front', 'desk']);
  });

  it('tells the computer that set it without the account saying so', async () => {
    const desk = computer();
    const watching = page(7);
    await desk.watch(watching.caller, 'front', true);
    await desk.set('notes', 'front', 'desk');
    await vi.waitFor(() => expect(watching.heard.at(-1)).toEqual(['front', 'desk']));
  });

  it('stops telling a page that stopped watching or went', async () => {
    const desk = computer();
    const [one, two] = [page(1), page(2)];
    await desk.watch(one.caller, 'front', true);
    await desk.watch(two.caller, 'front', true);
    expect(desk.watching(1)).toBe(true);
    await desk.watch(one.caller, 'front', false);
    desk.stop(2);
    expect([desk.watching(1), desk.watching(2)]).toEqual([false, false]);
    await desk.set('notes', 'front', 'desk');
    await desk.changed();
    expect([one.heard.length, two.heard.length]).toEqual([1, 1]);
  });
});
