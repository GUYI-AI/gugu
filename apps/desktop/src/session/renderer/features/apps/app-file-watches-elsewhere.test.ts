import { describe, expect, it, vi } from 'vitest';
import type { FileChangesEvent } from '@shared/core/fs/fsEvents';
import { answerAppFileWatches, type AppFileHeard, type AppFileWatchRequest } from './app-file-watches-elsewhere';
import type { CanonicalPath } from '@gugu/session-shared/canonical-path';

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function rig(located: boolean | 'offline' | 'refused' | 'outdated' = true) {
  let request: (r: AppFileWatchRequest) => void = () => {};
  const feeds = new Set<(event: FileChangesEvent) => void>();
  const heard: AppFileHeard[] = [];
  const letGo = vi.fn();
  const refusals = new Set<(error: unknown) => void>();
  const watch = vi.fn((_workspace: unknown, _path: string, _kind: string, cb: (event: FileChangesEvent) => void, failed: (error: unknown) => void) => {
    feeds.add(cb);
    refusals.add(failed);
    return () => { feeds.delete(cb); refusals.delete(failed); letGo(); };
  });
  const warn = vi.fn();
  const back = new Set<() => void>();
  const lost = new Set<() => void>();
  const locate = vi.fn(async (_workspace: string) => {
    if (located === 'offline') throw Object.assign(new Error('offline'), { code: 'unavailable' });
    if (located === 'refused') throw new Error('/srv/a is already a folder of another project');
    if (located === 'outdated') throw new Error("Gugu on old-b has no 'sessionTimeline.resolveFolderWorkspace'");
    return located ? { projectId: 'remote:d', workspaceId: 'w', root: '/srv/a' as CanonicalPath } : null;
  });
  answerAppFileWatches({
    onRequest: (handler) => { request = handler; return () => {}; },
    reply: (one) => heard.push(one),
    locate,
    link: () => (located === 'offline' ? 'away' : located === 'outdated' ? 'tooOld' : 'open'),
    whenBack: (_workspace, again) => { back.add(again); return () => back.delete(again); },
    whenLost: (_workspace, gone) => { lost.add(gone); return () => lost.delete(gone); },
    watch,
    warn,
  });
  const fire = (update: FileChangesEvent['update'], workspaceId = 'w') => feeds.forEach((feed) => feed({ projectId: 'remote:d', workspaceId, update }));
  const change = (kind: 'create' | 'update' | 'delete', path: string) => ({ kind: 'changes' as const, changes: [{ kind, path: path as CanonicalPath, entryType: 'file' as const }] });
  const loseLink = () => { for (const gone of [...lost]) gone(); };
  const refuse = () => { for (const failed of [...refusals]) failed(new Error('Workspace is unavailable')); };
  const comeBack = (now: boolean | 'offline') => { located = now; for (const again of [...back]) again(); };
  return { request: (r: AppFileWatchRequest) => request(r), heard, fire, change, letGo, watch, feeds, warn, locate, back, comeBack, lost, loseLink, refuse };
}

describe('a page hearing one folder on another machine', () => {
  it('hears what changes below it by its path in the working copy, not .git or node_modules', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', folder: '', on: true });
    await flush();
    r.fire(r.change('create', '/srv/a/new.txt'));
    r.fire(r.change('update', '/srv/a/.git/index'));
    r.fire(r.change('update', '/srv/a/node_modules/x/y.js'));
    r.fire(r.change('create', '/srv/b/elsewhere.txt'));
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'changes', changes: [{ kind: 'create', path: 'new.txt' }] } }]);
  });

  it('a named folder: only below it, and that folder is watched there', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', folder: 'docs', on: true });
    await flush();
    expect(r.watch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w' }), '/srv/a/docs', 'folder', expect.any(Function), expect.any(Function));
    r.fire(r.change('update', '/srv/a/docs2/a.md'));
    r.fire(r.change('update', '/srv/a/docs/a.md'));
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'changes', changes: [{ kind: 'update', path: 'docs/a.md' }] } }]);
    r.request({ key: 'k', workspace: 'session:s', folder: 'docs', on: false });
    expect(r.letGo).toHaveBeenCalled();
  });

  it('releases the previous lease on a repeated request and keeps one callback', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', folder: '', on: true });
    await flush();
    r.request({ key: 'k', workspace: 'session:s', folder: '', on: true });
    await flush();
    expect(r.letGo).toHaveBeenCalledTimes(1);
    expect(r.feeds.size).toBe(1);
    r.fire({ kind: 'resync' });
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'resync' } }]);
  });
});

describe('a page hearing one file on another machine', () => {
  it('hears that file, by the name it asked with, from the event the file panel hears', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', file: 'docs/a.md', on: true });
    await flush();
    r.fire(r.change('update', '/srv/a/docs/other.md'));
    r.fire(r.change('update', '/srv/a/docs/a.md'), 'another-workspace');
    expect(r.heard).toEqual([]);
    r.fire(r.change('delete', '/srv/a/docs/a.md'));
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'changes', changes: [{ kind: 'delete', path: 'docs/a.md' }] } }]);
    r.fire({ kind: 'resync' });
    expect(r.heard.at(-1)).toEqual({ key: 'k', change: { kind: 'resync' } });
  });

  it('has its file watched there, and lets go with the watch', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', file: '/srv/a/docs/a.md', on: true });
    await flush();
    expect(r.watch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w' }), '/srv/a/docs/a.md', 'file', expect.any(Function), expect.any(Function));
    r.request({ key: 'k', workspace: 'session:s', file: '/srv/a/docs/a.md', on: false });
    expect(r.letGo).toHaveBeenCalled();
    expect(r.feeds.size).toBe(0);
  });


  it('watches the top for a file there, and no folder for one outside the working copy', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', file: 'a.md', on: true });
    await flush();
    expect(r.watch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w' }), '/srv/a/a.md', 'file', expect.any(Function), expect.any(Function));
    r.watch.mockClear();
    r.request({ key: 'o', workspace: 'session:s', file: '/tmp/outside.md', on: true });
    await flush();
    expect(r.watch).not.toHaveBeenCalled();
  });

  it('says so when this window does not hold the session', async () => {
    const r = rig(false);
    r.request({ key: 'k', workspace: 'session:s', file: 'a.md', on: true });
    await flush();
    expect(r.warn).toHaveBeenCalled();
    expect(r.feeds.size).toBe(0);
  });

  it('stopped in the same turn, while it is still being found: nothing is watched', async () => {
    const r = rig();
    r.request({ key: 'k', workspace: 'session:s', file: 'a.md', on: true });
    r.request({ key: 'k', workspace: 'session:s', file: 'a.md', on: false });
    await flush();
    expect(r.watch).not.toHaveBeenCalled();
  });
});

describe('a project folder on another machine', () => {
  const workspace = 'folder:dev-b//srv/a';

  it('is found by its place and heard as a session\'s working copy is: its top, a folder and a file', async () => {
    const r = rig();
    r.request({ key: 'top', workspace, folder: '', on: true });
    r.request({ key: 'src', workspace, folder: 'src', on: true });
    r.request({ key: 'file', workspace, file: 'src/a.md', on: true });
    await flush();
    expect(r.locate.mock.calls.map(([asked]) => asked)).toEqual([workspace, workspace, workspace]);
    expect(r.watch.mock.calls.map(([, path, kind]) => [path, kind])).toEqual([['/srv/a', 'folder'], ['/srv/a/src', 'folder'], ['/srv/a/src/a.md', 'file']]);
    r.fire(r.change('update', '/srv/a/src/a.md'));
    expect(r.heard.map(({ key }) => key)).toEqual(['top', 'src', 'file']);
  });

  it('out of reach: the page is told to read again (where it says that machine is offline), and it is heard once that machine is back', async () => {
    const r = rig('offline');
    r.request({ key: 'k', workspace, folder: 'src', on: true });
    await flush();
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'resync' } }]);
    expect(r.watch).not.toHaveBeenCalled();
    r.comeBack(true);
    await flush();
    expect(r.watch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w' }), '/srv/a/src', 'folder', expect.any(Function), expect.any(Function));
    expect(r.heard.at(-1)).toEqual({ key: 'k', change: { kind: 'resync' } });
    expect(r.back.size, 'no longer waiting for it').toBe(0);
  });

  it('its machine going out of reach while heard: the page is told to read again (where it says so), and stops being told once let go', async () => {
    const r = rig();
    r.request({ key: 'k', workspace, folder: 'src', on: true });
    await flush();
    r.loseLink();
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'resync' } }]);
    r.request({ key: 'k', workspace, folder: 'src', on: false });
    expect(r.lost.size).toBe(0);
    expect(r.letGo).toHaveBeenCalledTimes(1);
  });

  it('refused by its machine while that machine is reachable: the page reads again, where it meets the refusal, and nothing waits for a reconnect that will not come', async () => {
    const r = rig('refused');
    r.request({ key: 'k', workspace, folder: 'src', on: true });
    await flush();
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'resync' } }]);
    expect(r.back.size).toBe(0);
    expect(r.watch).not.toHaveBeenCalled();
    expect(r.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ workspace, error: expect.stringContaining('another project') }));
  });

  it('on a machine too old to answer (its link says so, as the version check concluded): said once, nothing waits, nothing is read again', async () => {
    const r = rig('outdated');
    r.request({ key: 'k', workspace, folder: '', on: true });
    await flush();
    expect(r.watch).not.toHaveBeenCalled();
    expect(r.back.size).toBe(0);
    expect(r.heard).toEqual([]);
    expect(r.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ workspace }));
  });

  it('stopped while its machine is out of reach: it waits for that machine no more', async () => {
    const r = rig('offline');
    r.request({ key: 'k', workspace, folder: '', on: true });
    await flush();
    r.request({ key: 'k', workspace, folder: '', on: false });
    expect(r.back.size).toBe(0);
  });
});

describe('a watch its machine refuses once it is set up (that workspace is no longer there: its folder left its project, its records were reset)', () => {
  const workspace = 'folder:dev-b//srv/a';

  it('finds the folder again by its path, once, and is heard on what it is now', async () => {
    const r = rig();
    r.request({ key: 'k', workspace, folder: 'src', on: true });
    await flush();
    r.locate.mockResolvedValueOnce({ projectId: 'remote:d', workspaceId: 'w2', root: '/srv/a' as CanonicalPath });
    r.refuse();
    await flush();
    expect(r.locate).toHaveBeenCalledTimes(2);
    expect(r.watch.mock.calls.map(([found]) => (found as { workspaceId: string }).workspaceId)).toEqual(['w', 'w2']);
    expect(r.letGo).toHaveBeenCalledTimes(1);
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'resync' } }]);
    r.fire(r.change('create', '/srv/a/src/new.md'), 'w2');
    expect(r.heard.at(-1)).toEqual({ key: 'k', change: { kind: 'changes', changes: [{ kind: 'create', path: 'src/new.md' }] } });
  });

  it('refused again as found anew: said once — the page reads again, where it meets why — and not asked again', async () => {
    const r = rig();
    r.request({ key: 'k', workspace, folder: 'src', on: true });
    await flush();
    r.refuse();
    await flush();
    r.refuse();
    await flush();
    expect(r.locate).toHaveBeenCalledTimes(2);
    expect(r.watch).toHaveBeenCalledTimes(2);
    expect(r.heard).toEqual([{ key: 'k', change: { kind: 'resync' } }, { key: 'k', change: { kind: 'resync' } }]);
    expect(r.feeds.size).toBe(0);
    expect(r.warn).toHaveBeenCalledWith('A file watch was refused by its machine', expect.objectContaining({ workspace }));
  });
});
