import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import type { AppWindowRequest } from './app-window-link';

const owner = vi.hoisted(() => ({ root: '' }));
vi.mock('./apps-root', () => ({ appsRoot: () => join(owner.root, 'apps') }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
/** The module as this process has just loaded it, and what its window answers. */
async function load() {
  const link = await import('./app-window-link'), calls = await import('../../../../foundation/server/window-calls');
  return { ...link, answers: (appPage: (request: AppWindowRequest) => unknown) => windowOverLink({ appPage }, calls) };
}
const fresh = () => mkdtempSync(join(tmpdir(), 'app-owner-'));
const clear = { kind: 'clear', appId: 'example' } as const;
const remove = { kind: 'remove', appId: clear.appId } as const;
const absent = () => Object.assign(new Error('not connected'), { code: 'window_absent' });
beforeEach(() => { owner.root = fresh(); });
afterEach(() => { windowOverLink(null); vi.resetModules(); });

it('keeps the request across a restart, scoped to the account, until the window acknowledges it', async () => {
  const first = await load();
  const a = owner.root;
  first.answers(async () => { throw absent(); });
  await first.onAppWindow(remove);
  vi.resetModules();
  const next = await load();
  const send = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(true);
  next.answers(send);
  owner.root = fresh();
  await next.flushPendingAppStorage();
  expect(send).not.toHaveBeenCalled();
  owner.root = a;
  await expect(next.flushPendingAppStorage()).rejects.toThrow('did not confirm');
  await next.flushPendingAppStorage();
  await next.flushPendingAppStorage();
  expect(send.mock.calls).toEqual([[remove], [remove]]);
});

it('holds activation behind an in-flight flush and never starts a second clear for the same request', async () => {
  const link = await load();
  link.answers(async () => { throw absent(); });
  await link.onAppWindow({ kind: 'remove', appId: clear.appId });
  const ack = Promise.withResolvers<boolean>();
  const send = vi.fn().mockReturnValueOnce(ack.promise).mockResolvedValue(null);
  link.answers(send);
  const flush = link.flushPendingAppStorage();
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(remove));
  const activate = link.onAppWindow({ ...clear, kind: 'activate' });
  await Promise.resolve();
  expect(send).toHaveBeenCalledTimes(1);
  ack.resolve(true);
  await Promise.all([flush, activate]);
  expect(send.mock.calls).toEqual([[remove], [{ ...clear, kind: 'activate' }]]);
});

it('keeps normal failures visible without scheduling a failed clear for later', async () => {
  const link = await load();
  const failure = Object.assign(new Error('window_absent'), { code: 'window_failed' });
  link.answers(async () => { throw failure; });
  for (const kind of ['disable', 'permissions', 'bytes', 'installed', 'clear', 'activate'] as const) {
    await expect(link.onAppWindow({ kind, appId: clear.appId })).rejects.toMatchObject({ code: failure.code, message: failure.message });
  }
  const send = vi.fn().mockResolvedValue(true);
  link.answers(send);
  await link.flushPendingAppStorage();
  expect(send).not.toHaveBeenCalled();
});

it('treats a disappearing window during the close subscription as the end of the page', async () => {
  const link = await load();
  link.answers(async request => {
    if (request.kind === 'isOpen') return true;
    throw absent();
  });
  const closed = vi.fn();
  const failed = vi.fn();
  expect(await link.appPageOpen('example', closed, failed)).toBe(true);
  await vi.waitFor(() => expect(closed).toHaveBeenCalledExactlyOnceWith('example'));
  expect(failed).not.toHaveBeenCalled();
});

it.each(['window_absent', 'account_not_shown'])('refuses a clear on %s and never erases later writes on reattach', async code => {
  const link = await load();
  link.answers(async () => { throw Object.assign(new Error('not here'), { code }); });
  await expect(link.onAppWindow(clear)).rejects.toThrow();
  const send = vi.fn().mockResolvedValue(true);
  link.answers(send);
  await link.flushPendingAppStorage();
  await link.onAppWindow({ kind: 'activate', appId: clear.appId });
  expect(send.mock.calls).toEqual([[{ kind: 'activate', appId: clear.appId }]]);
});

it('never repeats an explicit clear when the window cleared but its acknowledgement was lost', async () => {
  const link = await load();
  const partition = new Set(['old']);
  link.answers(async () => { partition.clear(); throw absent(); });
  await expect(link.onAppWindow(clear)).rejects.toThrow();
  expect(partition.size).toBe(0);
  partition.add('new in B');
  link.answers(async request => { if (request.kind === 'clear') partition.clear(); return true; });
  await link.flushPendingAppStorage();
  await link.onAppWindow({ kind: 'activate', appId: clear.appId });
  expect([...partition]).toEqual(['new in B']);
});
