import type { Keeping } from '../../../../../shared/keeping';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftStore, type DraftCall, type DraftReply } from '@shared/core/editor/draft';

const f = vi.hoisted(() => ({
  capabilities: new Set<string>(),
  machine: vi.fn(async () => null as { deviceId: string; projectId: string | null } | null),
  remote: vi.fn(),
  root: '',
  shown: [] as string[],
  dialogDir: '',
  dialogFile: '',
  cancelSave: false,
  saveAskedAt: undefined as string | undefined,
  openIn: vi.fn(async () => undefined),
  embedder: vi.fn<(id: number, method: string, params: unknown) => Promise<unknown>>(async () => undefined),
  windowsNames: false,
  token: vi.fn(async () => null as string | null),
}));
const selection = vi.hoisted(() => ({ accountId: 'account' }));
const editor = vi.hoisted(() => ({ listBuffers: vi.fn(), clearBuffer: vi.fn(), saveBuffer: vi.fn(), saveBase: vi.fn() }));
vi.mock('@main/core/editor/editor-buffer-service', () => ({ editorBufferService: editor }));
// The changes view names its workspace by id; its folder is the one this file works in.
vi.mock('@main/core/projects/utils', async (original) => ({ ...await original<object>(), persistedWorkspacePath: () => f.root }));
// `windowsNames`: one case names saved files as Windows does (`:` saved as `_`) on this real disk. Only `entryPath`, the one
// place a saved name is decided, reads the separator as Windows; the working copy's own path checks keep this machine's.
vi.mock('node:path', async (original) => {
  const real = await original<typeof import('node:path')>();
  const named: Record<string, unknown> = { ...real, get sep() { return f.windowsNames && new Error().stack?.includes('entryPath') ? '\\' : real.sep; } };
  named.default = named;
  return named;
});
vi.mock('electron', () => ({
  app: { getPath: (name: string) => `/downloads-of-${name}` },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [f.dialogDir] }), showSaveDialog: async (options: { defaultPath?: string }) => { f.saveAskedAt = options.defaultPath; return f.cancelSave ? { canceled: true, filePath: undefined } : { canceled: false, filePath: f.dialogFile }; } },
}));
vi.mock('../app/file-handlers', () => ({ revealFile: (p: string) => f.shown.push(p) }));
vi.mock('@main/lib/events', () => {
  const listeners = new Map<unknown, Set<(data: unknown) => void>>();
  return { events: {
    on: (channel: unknown, handler: (data: unknown) => void) => { if (!listeners.has(channel)) listeners.set(channel, new Set()); listeners.get(channel)!.add(handler); return () => listeners.get(channel)!.delete(handler); },
    emit: (channel: unknown, data: unknown) => { for (const handler of listeners.get(channel) ?? []) handler(data); },
  } };
});
vi.mock('@main/core/app/service', () => ({ appService: { openIn: f.openIn } }));
vi.mock('./app-bridge-relay', () => ({ invokeInEmbedder: f.embedder }));
vi.mock('@main/core/apps/apps-root', () => ({ windowAppSelection: () => selection, appsService: () => ({ hasCapability: (_app: string, cap: string) => f.capabilities.has(cap), get: () => ({ manifest: { id: 'reader' } }) }) }));
vi.mock('@main/core/apps/account-token', () => ({ currentAccountAccessToken: f.token, resolveAccountFile: vi.fn(), uploadAccountKeptFile: vi.fn(), publishAccountFile: vi.fn(), forgetAccountFile: vi.fn() }));
// The window's answer is `keepInWindow`'s own test.
vi.mock('@main/core/keep-in-window', () => ({ keepInWindow: (_files: unknown, run: (leave: unknown) => unknown) => run({}) }));
vi.mock('@main/core/apps/file-sync', () => ({ fileSync: {}, localFileService: { removed() {}, renamed() {} }, fileServiceUrl: vi.fn() }));
vi.mock('@main/core/apps/app-icon', () => ({ renderAppIcon: vi.fn() }));
vi.mock('@main/core/sessions/session-family', () => ({ otherMachines: () => ({ isThisDevice: async (id: string) => id === 'dev-here' }) }));
vi.mock('@main/core/apps/app-programs-elsewhere', () => ({ sessionMachine: f.machine, callOnSessionMachine: f.remote }));
vi.mock('@main/core/apps/app-agent-context', () => ({ agentSessionContext: async () => ({ workspaceRoot: f.root, projectId: 'p', workspaceId: 'w' }) }));
vi.mock('@main/core/runtime/runtime-manager', () => ({ runtimeManager: { acquire: async () => ({ value: { git: { openWorktree: async () => { throw new Error('no git'); } } }, release: async () => undefined }) } }));
vi.mock('@main/core/workspaces/workspace-runtime', () => ({
  acquireWorkspaceRuntime: async (_r: unknown, workDir: string) => {
    const { FileTree } = await import('../../../../../../../packages/session-core/src/files/tree/file-tree');
    const watcher = { nudge: async () => false, watch: () => ({ ready: async () => {}, release: async () => {} }) };
    const fileTree = new (FileTree as never as new (o: unknown) => { ready(): Promise<unknown> })({ rootPath: workDir, watcher });
    await fileTree.ready();
    return { fileTree, release: async () => undefined };
  },
}));

const { removeAppFile, forwardTargets, downloadAppFile, saveBytesAs, entryPath, revealAppFile, listAppFiles, writeAppFileChunk, readAppFile, readAppFileText, appOpenInApps, openAppFileIn, appFileHerePath, openWithTarget, watchAppFile, watchAppFolder, FORWARD_MAX_BYTES } = await import('./app-files');
const { appFileDraft, draftHere } = await import('./app-files');
const { setFolderFileActions } = await import('./folder-file-actions');
const { setWindowWorkspaceRequest } = await import('./app-workspace-account');
const { events } = await import('@main/lib/events');
const { appFileHeardElsewhereChannel, appFileWatchElsewhereChannel, workingCopyMovedChannel } = await import('@shared/events/appEvents');
const { releaseWorkingCopies } = await import('./working-copy-files');
const { privatePasswordVaultDirectory } = await import('@gugu/core/local/state/protectedPrivateStorage');

/**
 * What every way of reaching a working copy's file answers to, each through the function its bridge verb calls: a door that
 * says `needs: null` leaves the gate to these. Each refusal is asserted by what it says, so a crash on the way cannot pass as one.
 */
const workspace = 'session:11111111-1111-4111-8111-111111111111';
const page = () => ({ pageId: 7, embedderId: 8, extensionId: 'reader', handed: null }) as never;
const PRIVATE = /protected private storage/;
const DENIED = /Not permitted/;
let outside = '';
let home = '';

beforeEach(async () => {
  releaseWorkingCopies(7);
  f.capabilities.clear();
  f.shown.length = 0;
  f.openIn.mockClear();
  f.embedder.mockClear();
  f.machine.mockResolvedValue(null);
  f.root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'gates-root-')));
  outside = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'gates-out-')));
  home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'gates-home-')));
  f.dialogDir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'gates-save-')));
  f.dialogFile = path.join(f.dialogDir, 'saved.bin');
  f.cancelSave = false;
  vi.stubEnv('GUGU_HOME', home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of [f.root, outside, home, f.dialogDir]) await fsp.rm(dir, { recursive: true, force: true });
});

/** The vault inside the working copy, and the relative name of a file in it. */
function vaultInside(): string {
  vi.stubEnv('GUGU_HOME', path.join(f.root, 'home'));
  fs.mkdirSync(privatePasswordVaultDirectory(), { recursive: true });
  const secret = path.join(privatePasswordVaultDirectory(), 'vault.bin');
  fs.writeFileSync(secret, 'canary');
  return path.relative(f.root, secret);
}

describe('remove', () => {
  it('a refusal reaches the page, and no tab hears the file went', async () => {
    f.capabilities.add('files:write');
    const moved: unknown[] = [];
    const off = events.on(workingCopyMovedChannel as never, ((said: unknown) => moved.push(said)) as never);
    vaultInside();
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'keep me');
    await expect(removeAppFile(page(), { ref: { workspace, id: 'a.txt' } })).rejects.toThrow(PRIVATE);
    expect(moved).toEqual([]);
    expect(fs.existsSync(path.join(f.root, 'a.txt'))).toBe(true);
    (off as () => void)();
  });

  it('a removal is done by the time it is answered', async () => {
    f.capabilities.add('files:write');
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'gone');
    await removeAppFile(page(), { ref: { workspace, id: 'a.txt' } });
    expect(fs.existsSync(path.join(f.root, 'a.txt'))).toBe(false);
  });
});

describe('forward', () => {
  it('reads nothing for a page with no file capability', async () => {
    fs.writeFileSync(path.join(f.root, '.env'), 'TOKEN=canary');
    await expect(forwardTargets(page(), { refs: [{ workspace, id: '.env' }] })).rejects.toThrow(DENIED);
  });

  it('the file a page was handed needs nothing', async () => {
    fs.writeFileSync(path.join(f.root, 'mine.txt'), 'mine');
    const handed = { pageId: 7, extensionId: 'reader', handed: { workspace, id: 'mine.txt' }, personOpened: true } as never;
    const detail = await forwardTargets(handed, { refs: [{ workspace, id: 'mine.txt' }] }) as { copies: { bytes: Uint8Array }[] };
    expect(Buffer.from(detail.copies[0]!.bytes).toString()).toBe('mine');
  });

  it('another machine asks for all-machines', async () => {
    f.capabilities.add('files:read');
    f.machine.mockResolvedValue({ deviceId: 'dev-b', projectId: 'p' });
    await expect(forwardTargets(page(), { refs: [{ workspace, id: 'a.txt' }] })).rejects.toThrow(/files:read:all-machines/);
    expect(f.remote).not.toHaveBeenCalled();
  });

  it('a file rewritten while it is read comes out one version', async () => {
    f.capabilities.add('files:read');
    const size = 3 * 1024 * 1024;
    const file = path.join(f.root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(size, 0x41));
    let changed = false;
    const detail = await forwardTargets(page(), { refs: [{ workspace, id: 'big.bin' }], transferId: 't' }, () => {
      if (!changed) { changed = true; fs.writeFileSync(file, Buffer.alloc(size, 0x42)); }
    }) as { copies: { bytes: Uint8Array }[] };
    const bytes = Buffer.from(detail.copies[0]!.bytes);
    expect(bytes.filter((byte) => byte === 0x42).length).toBe(size);
  });

  it('a file that never settles is said, not sent', async () => {
    f.capabilities.add('files:read');
    const size = 3 * 1024 * 1024;
    const file = path.join(f.root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(size, 0x41));
    let n = 0;
    await expect(forwardTargets(page(), { refs: [{ workspace, id: 'big.bin' }], transferId: 't' }, () => {
      fs.writeFileSync(file, Buffer.alloc(size, 0x43 + (n++ % 2)));
    })).rejects.toMatchObject({ code: 'content-changed' });
  });

  it('over the limit it is refused before it is read', async () => {
    f.capabilities.add('files:read');
    const file = path.join(f.root, 'huge.bin');
    fs.closeSync(fs.openSync(file, 'w'));
    fs.truncateSync(file, FORWARD_MAX_BYTES + 1);
    const heard = vi.fn();
    await expect(forwardTargets(page(), { refs: [{ workspace, id: 'huge.bin' }], transferId: 't' }, heard)).rejects.toMatchObject({ code: 'too-large' });
    expect(heard).not.toHaveBeenCalled();
  });

  it('reads no protected storage', async () => {
    f.capabilities.add('files:read');
    const secret = vaultInside();
    await expect(forwardTargets(page(), { refs: [{ workspace, id: secret }] })).rejects.toThrow(PRIVATE);
  });

  it('the limit is of all the files together', async () => {
    f.capabilities.add('files:read');
    // Each alone is within the limit; together they are one byte over. The small one goes first, so only a byte is read.
    fs.writeFileSync(path.join(f.root, 'one.bin'), 'x');
    fs.closeSync(fs.openSync(path.join(f.root, 'two.bin'), 'w'));
    fs.truncateSync(path.join(f.root, 'two.bin'), FORWARD_MAX_BYTES);
    await expect(forwardTargets(page(), { refs: ['one.bin', 'two.bin'].map((id) => ({ workspace, id })) })).rejects.toMatchObject({ code: 'too-large' });
  });
});

describe('reading a whole file', () => {
  it('readAppFileText and a download hear the same answer to a file that never settles', async () => {
    f.capabilities.add('files:read');
    const size = 3 * 1024 * 1024;
    const file = path.join(f.root, 'moving.txt');
    fs.writeFileSync(file, Buffer.alloc(size, 0x41));
    let n = 0;
    const moving = () => { fs.writeFileSync(file, Buffer.alloc(size, 0x43 + (n++ % 2))); };
    await expect(readAppFileText(page(), { ref: { workspace, id: 'moving.txt' }, maxBytes: size * 2, transferId: 't' }, moving)).rejects.toMatchObject({ code: 'content-changed' });
    await expect(downloadAppFile(page(), { ref: { workspace, id: 'moving.txt' }, transferId: 't' }, null, moving)).rejects.toMatchObject({ code: 'content-changed' });
    expect(fs.existsSync(f.dialogFile)).toBe(false);
  });
});

describe('downloading a folder', () => {
  it('saves nothing for a page with no file capability', async () => {
    fs.mkdirSync(path.join(f.root, 'sub'));
    fs.writeFileSync(path.join(f.root, 'sub', 'secret.txt'), 'canary');
    await expect(downloadAppFile(page(), { ref: { workspace, id: 'sub' }, folder: true }, null)).rejects.toThrow(DENIED);
    expect(fs.existsSync(path.join(f.dialogDir, 'sub'))).toBe(false);
  });

  it('saves nothing of a working copy holding protected storage', async () => {
    f.capabilities.add('files:read');
    const secret = vaultInside();
    const folder = path.dirname(secret);
    await expect(downloadAppFile(page(), { ref: { workspace, id: folder }, folder: true }, null)).rejects.toThrow(PRIVATE);
    expect(fs.readdirSync(f.dialogDir)).toEqual([]);
  });

  it('a dangling link is left out and said; what is saved stays', async () => {
    f.capabilities.add('files:read');
    fs.mkdirSync(path.join(f.root, 'sub'));
    fs.writeFileSync(path.join(f.root, 'sub', 'ok.txt'), 'ok');
    fs.symlinkSync('/no/such/target', path.join(f.root, 'sub', 'dangling'));
    await expect(downloadAppFile(page(), { ref: { workspace, id: 'sub' }, folder: true }, null)).resolves.toEqual({ skipped: ['sub/dangling'] });
    expect(fs.readFileSync(path.join(f.dialogDir, 'sub', 'ok.txt'), 'utf8')).toBe('ok');
  });

  it('a link out of the working copy, or to a folder above it, is not followed', async () => {
    f.capabilities.add('files:read');
    fs.mkdirSync(path.join(f.root, 'sub'));
    fs.writeFileSync(path.join(f.root, 'sub', 'ok.txt'), 'ok');
    fs.writeFileSync(path.join(outside, 'id_rsa'), 'canary');
    fs.symlinkSync(outside, path.join(f.root, 'sub', 'out'));
    fs.symlinkSync(path.join(outside, 'id_rsa'), path.join(f.root, 'sub', 'key'));
    fs.symlinkSync(path.join(f.root, 'sub'), path.join(f.root, 'sub', 'loop'));
    const saved = await downloadAppFile(page(), { ref: { workspace, id: 'sub' }, folder: true }, null) as { skipped: string[] };
    expect(saved.skipped.toSorted()).toEqual(['sub/key', 'sub/loop', 'sub/out']);
    expect(fs.readdirSync(path.join(f.dialogDir, 'sub'))).toEqual(['ok.txt']);
  });
});

describe('a name from elsewhere saved here', () => {
  it('on Windows, a POSIX name that is a path there resolves nowhere', () => {
    const root = 'D:\\Downloads\\sub';
    for (const name of ['..\\evil', '..\\..\\evil', 'a\\b', 'C:', 'C:evil', 'C:\\evil', 'D:evil', 'd:evil', 'D:', '\\\\host\\share', '../evil', '..', '.', '', 'a\u0000b']) {
      expect(entryPath(root, name, path.win32), name).toBeNull();
    }
    expect(entryPath(root, 'report (2).pdf', path.win32)).toBe('D:\\Downloads\\sub\\report (2).pdf');
  });

  it('on Windows, a name on the drive the folder is on (`D:evil` under `D:\\`) is not the file `evil` beside it', () => {
    expect(entryPath('D:\\Downloads\\sub', 'D:evil', path.win32)).toBeNull();
  });

  it('on Windows, a `:` inside a name is saved as `_`, never as an NTFS stream; a drive in front is still refused', () => {
    expect(entryPath('D:\\Downloads\\sub', 'notes 10:30.txt', path.win32)).toBe('D:\\Downloads\\sub\\notes 10_30.txt');
    expect(entryPath('D:\\Downloads\\sub', 'log 1:2:3.txt', path.win32)).toBe('D:\\Downloads\\sub\\log 1_2_3.txt');
    for (const name of ['C:foo', 'D:foo', 'c:', 'C:foo:bar', 'a:b:c']) expect(entryPath('D:\\Downloads\\sub', name, path.win32), name).toBeNull();
  });

  it('on POSIX, the same names are refused, so a working copy saves alike everywhere', () => {
    for (const name of ['../evil', 'a/b', '..', '.', '', 'a\\b', '..\\evil', 'C:evil']) expect(entryPath('/dl/sub', name, path.posix), name).toBeNull();
    expect(entryPath('/dl/sub', 'notes 10:30.txt', path.posix)).toBe('/dl/sub/notes 10:30.txt');
  });

  it('a folder whose two names become one here keeps both: the later as 「 (2)」, each with its own bytes', async () => {
    f.capabilities.add('files:read');
    fs.mkdirSync(path.join(f.root, 'sub', 'logs:old'), { recursive: true });
    fs.mkdirSync(path.join(f.root, 'sub', 'logs_old'));
    fs.writeFileSync(path.join(f.root, 'sub', 'notes 10:30.txt'), 'colon');
    fs.writeFileSync(path.join(f.root, 'sub', 'notes 10_30.txt'), 'underscore');
    fs.writeFileSync(path.join(f.root, 'sub', 'logs:old', 'a.txt'), 'in colon folder');
    fs.writeFileSync(path.join(f.root, 'sub', 'logs_old', 'a.txt'), 'in underscore folder');
    f.windowsNames = true;
    try {
      await expect(downloadAppFile(page(), { ref: { workspace, id: 'sub' }, folder: true }, null)).resolves.toBe(true);
    } finally {
      f.windowsNames = false;
    }
    const saved = path.join(f.dialogDir, 'sub');
    expect(fs.readdirSync(saved).toSorted()).toEqual(['logs_old', 'logs_old (2)', 'notes 10_30 (2).txt', 'notes 10_30.txt']);
    const bytes = (name: string) => fs.readFileSync(path.join(saved, name), 'utf8');
    expect([bytes('notes 10_30.txt'), bytes('notes 10_30 (2).txt')].toSorted()).toEqual(['colon', 'underscore']);
    expect([bytes('logs_old/a.txt'), bytes('logs_old (2)/a.txt')].toSorted()).toEqual(['in colon folder', 'in underscore folder']);
  });

  it('a link left where a file would be saved is a taken name: the file goes beside it, nothing through it', async () => {
    f.capabilities.add('files:read');
    fs.writeFileSync(path.join(f.root, 'note.txt'), 'hello');
    const through = path.join(outside, 'written-through.txt');
    fs.symlinkSync(through, path.join(f.dialogDir, 'note.txt'));
    await expect(downloadAppFile(page(), { refs: [{ workspace, id: 'note.txt' }] }, null)).resolves.toBe(1);
    expect(fs.existsSync(through)).toBe(false);
    expect(fs.readlinkSync(path.join(f.dialogDir, 'note.txt'))).toBe(through);
    expect(fs.readFileSync(path.join(f.dialogDir, 'note (2).txt'), 'utf8')).toBe('hello');
  });

  it('several files are one tap of one account: signed in as another, the rest is not saved', async () => {
    f.capabilities.add('files:read');
    for (const name of ['one.txt', 'two.txt']) fs.writeFileSync(path.join(f.root, name), name);
    const token = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;
    // The switch happens once the first file is on disk.
    f.token.mockImplementation(async () => token(fs.existsSync(path.join(f.dialogDir, 'one.txt')) ? 'second' : 'first'));
    try {
      await expect(downloadAppFile(page(), { refs: ['one.txt', 'two.txt'].map((id) => ({ workspace, id })) }, null)).resolves.toBe(1);
      expect(fs.existsSync(path.join(f.dialogDir, 'two.txt'))).toBe(false);
    } finally {
      f.token.mockImplementation(async () => null);
    }
  });

  it('a folder holding such names saves the rest under the folder chosen and says which were left out', async () => {
    f.capabilities.add('files:read');
    fs.mkdirSync(path.join(f.root, 'sub', '..\\up'), { recursive: true });
    fs.writeFileSync(path.join(f.root, 'sub', 'ok.txt'), 'ok');
    fs.writeFileSync(path.join(f.root, 'sub', '..\\evil'), 'canary');
    fs.writeFileSync(path.join(f.root, 'sub', 'a\\b'), 'canary');
    fs.writeFileSync(path.join(f.root, 'sub', '..\\up', 'deep'), 'canary');
    const saved = await downloadAppFile(page(), { ref: { workspace, id: 'sub' }, folder: true }, null) as { skipped: string[] };
    expect(saved.skipped.toSorted()).toEqual(['sub/..\\evil', 'sub/..\\up', 'sub/a\\b']);
    expect(fs.readdirSync(f.dialogDir)).toEqual(['sub']);
    expect(fs.readdirSync(path.join(f.dialogDir, 'sub'))).toEqual(['ok.txt']);
  });

  it('several files: one whose name is a path is refused by name, before anything is written for it', async () => {
    f.capabilities.add('files:read');
    fs.writeFileSync(path.join(f.root, '..\\evil'), 'canary');
    await expect(downloadAppFile(page(), { refs: [{ workspace, id: '..\\evil' }] }, null)).rejects.toThrow('"..\\evil" cannot be saved here: it is a path, not a file name');
    expect(fs.readdirSync(f.dialogDir)).toEqual([]);
  });
});

describe('writing in parts', () => {
  const chunk = (name: string) => ({ place: { workspace }, path: name, uploadId: 'u', offset: 0, data: Buffer.from('x').toString('base64'), total: 1, final: true, expectedEtag: null });

  it('makes no folder through a link out of the working copy', async () => {
    f.capabilities.add('files:write');
    fs.symlinkSync(outside, path.join(f.root, 'out'));
    await expect(writeAppFileChunk(page(), chunk('out/made/deep/x.txt') as never)).rejects.toThrow(/outside this working copy/);
    expect(fs.existsSync(path.join(outside, 'made'))).toBe(false);
  });

  it('makes no folder above the working copy', async () => {
    f.capabilities.add('files:write');
    await expect(writeAppFileChunk(page(), chunk(`../${path.basename(outside)}/made/x.txt`) as never)).rejects.toThrow(/outside this working copy/);
    expect(fs.existsSync(path.join(outside, 'made'))).toBe(false);
  });

  it('makes the folders a new file inside needs', async () => {
    f.capabilities.add('files:write');
    await writeAppFileChunk(page(), chunk('made/deep/x.txt') as never);
    expect(fs.readFileSync(path.join(f.root, 'made', 'deep', 'x.txt'), 'utf8')).toBe('x');
  });
});

describe('listing', () => {
  it('says which entries are links, and what is behind one out of the working copy is not listed', async () => {
    f.capabilities.add('files:read');
    fs.mkdirSync(privatePasswordVaultDirectory(), { recursive: true });
    fs.writeFileSync(path.join(privatePasswordVaultDirectory(), 'recovery-key.bin'), 'canary');
    fs.writeFileSync(path.join(f.root, 'plain.txt'), 'x');
    fs.symlinkSync(privatePasswordVaultDirectory(), path.join(f.root, 'vaultlink'));
    fs.symlinkSync(outside, path.join(f.root, 'outlink'));
    fs.mkdirSync(path.join(f.root, 'in'));
    fs.symlinkSync(path.join(f.root, 'in'), path.join(f.root, 'inlink'));
    const top = await listAppFiles(page(), { place: { workspace } }) as { id: string; symlink?: true }[];
    expect(top.find((entry) => entry.id === 'plain.txt')?.symlink).toBeUndefined();
    expect(top.find((entry) => entry.id === 'vaultlink')?.symlink).toBe(true);
    await expect(listAppFiles(page(), { place: { workspace }, folder: 'vaultlink' })).rejects.toThrow(/outside this working copy/);
    await expect(listAppFiles(page(), { place: { workspace }, folder: 'outlink' })).rejects.toThrow(/outside this working copy/);
    await expect(listAppFiles(page(), { place: { workspace }, folder: 'inlink' })).resolves.toEqual([]);
  });
});

describe('a group folder on another machine', () => {
  const place = { workspace: 'folder:dev-b//home/b/repo' };
  it('asks for all-machines before anything goes there', async () => {
    f.capabilities.add('files:read');
    await expect(listAppFiles(page(), { place })).rejects.toThrow(/files:read:all-machines/);
    expect(f.remote).not.toHaveBeenCalled();
  });
  it('is listed on its machine', async () => {
    f.capabilities.add('files:read').add('files:read:all-machines');
    f.remote.mockResolvedValueOnce({ there: true, value: [] });
    await expect(listAppFiles(page(), { place })).resolves.toEqual([]);
    expect(f.remote.mock.calls[0]![1]).toEqual({ deviceId: 'dev-b' });
  });
  it('takes no write from here, whatever the page holds', async () => {
    f.capabilities.add('files:read').add('files:read:all-machines').add('files:write');
    f.remote.mockClear();
    await expect(writeAppFileChunk(page(), { place, path: 'a.txt', offset: 0, data: '', done: true } as never)).rejects.toThrow(/read-only/);
    expect(f.remote).not.toHaveBeenCalled();
  });
  it('opening one of its files asks for all-machines, then opens it beside the page by its folder path on that machine', async () => {
    f.capabilities.add('files:read');
    await expect(openWithTarget(page(), { ref: { workspace: place.workspace, id: 'docs/x.pdf' } })).rejects.toThrow(/files:read:all-machines/);
    f.capabilities.add('files:read:all-machines');
    await expect(openWithTarget(page(), { ref: { workspace: place.workspace, id: 'docs/x.pdf' } })).resolves.toEqual({
      kind: 'peek',
      target: { kind: 'mounted', place, deviceId: 'dev-b', folder: '/home/b/repo', path: 'docs/x.pdf', absolutePath: '/home/b/repo/docs/x.pdf', name: 'x.pdf', ask: false },
    });
  });
  it('is heard as a session elsewhere is, through the window, by its place: its top, a folder in it and one of its files', async () => {
    f.capabilities.add('files:read').add('files:read:all-machines');
    const asked: { key: string; on: boolean }[] = [];
    const off = events.on(appFileWatchElsewhereChannel as never, ((said: { key: string; on: boolean }) => asked.push(said)) as never);
    const heard: unknown[] = [];
    const stops = [
      await watchAppFolder(page(), place, undefined, (change) => heard.push(['top', change])),
      await watchAppFolder(page(), place, 'src', (change) => heard.push(['src', change])),
      await watchAppFile(page(), { workspace: place.workspace, id: 'src/x.md' }, (change) => heard.push(['file', change])),
    ];
    expect(asked.map(({ key: _key, ...rest }) => rest)).toEqual([
      { workspace: place.workspace, folder: '', on: true },
      { workspace: place.workspace, folder: 'src', on: true },
      { workspace: place.workspace, file: 'src/x.md', on: true },
    ]);
    const change = { kind: 'changes', changes: [{ kind: 'update', path: 'src/x.md' }] };
    for (const { key } of asked) events.emit(appFileHeardElsewhereChannel as never, { key, change } as never);
    expect(heard).toEqual([['top', change], ['src', change], ['file', change]]);
    for (const stop of stops) stop();
    expect(asked.slice(3).map(({ on }) => on)).toEqual([false, false, false]);
    (off as () => void)();
  });
});

describe('watching', () => {
  it('another machine asks for all-machines, a file and a folder alike', async () => {
    f.capabilities.add('files:read');
    f.machine.mockResolvedValue({ deviceId: 'dev-b', projectId: 'p' });
    const asked: unknown[] = [];
    const off = events.on(appFileWatchElsewhereChannel as never, ((said: unknown) => asked.push(said)) as never);
    await expect(watchAppFile(page(), { workspace, id: 'x.txt' }, () => undefined)).rejects.toThrow(/files:read:all-machines/);
    await expect(watchAppFolder(page(), { workspace }, undefined, () => undefined)).rejects.toThrow(/files:read:all-machines/);
    expect(asked).toEqual([]);
    (off as () => void)();
  });
  it('a session elsewhere is heard through the window by its place, a folder and a file alike', async () => {
    f.capabilities.add('files:read').add('files:read:all-machines');
    f.machine.mockResolvedValue({ deviceId: 'dev-b', projectId: 'p' });
    const asked: { key: string }[] = [];
    const off = events.on(appFileWatchElsewhereChannel as never, ((said: { key: string }) => asked.push(said)) as never);
    (await watchAppFolder(page(), { workspace }, 'docs', () => undefined))();
    (await watchAppFile(page(), { workspace, id: 'x.txt' }, () => undefined))();
    expect(asked.map(({ key: _key, ...rest }) => rest)).toEqual([
      { workspace, folder: 'docs', on: true }, { workspace, folder: 'docs', on: false },
      { workspace, file: 'x.txt', on: true }, { workspace, file: 'x.txt', on: false },
    ]);
    (off as () => void)();
  });
});

describe('reveal', () => {
  it('shows a file of the working copy', async () => {
    f.capabilities.add('files:read');
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'x');
    await revealAppFile(page(), { ref: { workspace, id: 'a.txt' } });
    expect(f.shown).toEqual([path.join(f.root, 'a.txt')]);
  });

  it('refuses a path leaving the working copy', async () => {
    f.capabilities.add('files:read');
    await expect(revealAppFile(page(), { ref: { workspace, id: '../../etc/passwd' } })).rejects.toThrow(/No file/);
    expect(f.shown).toEqual([]);
  });

  it('refuses protected storage', async () => {
    f.capabilities.add('files:read');
    const secret = vaultInside();
    await expect(revealAppFile(page(), { ref: { workspace, id: secret } })).rejects.toThrow(PRIVATE);
    expect(f.shown).toEqual([]);
  });

  it('refuses another machine', async () => {
    f.capabilities.add('files:read');
    f.machine.mockResolvedValue({ deviceId: 'dev-b', projectId: 'p' });
    await expect(revealAppFile(page(), { ref: { workspace, id: 'a.txt' } })).rejects.toThrow(/another computer/);
  });
});

describe('reveal and Open in, to a program of this computer', () => {
  const handedPage = (id: string) => ({ pageId: 7, extensionId: 'reader', handed: { workspace, id }, personOpened: true }) as never;

  it('a page with no file capability reaches neither', async () => {
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'x');
    await expect(revealAppFile(page(), { ref: { workspace, id: 'a.txt' } })).rejects.toThrow(DENIED);
    await expect(openAppFileIn(page(), { ref: { workspace, id: 'a.txt' }, app: 'vscode' })).rejects.toThrow(DENIED);
    expect(f.shown).toEqual([]);
    expect(f.openIn).not.toHaveBeenCalled();
    expect(f.embedder).not.toHaveBeenCalled();
  });

  it('an absolute path is the one handed to the page, or refused', async () => {
    f.capabilities.add('files:read');
    const file = path.join(outside, 'mine.txt');
    fs.writeFileSync(file, 'x');
    await expect(revealAppFile(page(), { ref: { workspace, id: file } })).rejects.toThrow(/handed|Not permitted|absolute/i);
    await expect(appFileHerePath(page(), { workspace, id: file })).rejects.toThrow(/handed|Not permitted|absolute/i);
    expect(await appFileHerePath(handedPage(file), { workspace, id: file })).toBe(file);
  });

  it('a file outside opened for an agent or an App, not by the person: not revealed, not opened in a program or another tab', async () => {
    f.capabilities.add('files:read');
    const file = path.join(outside, 'mine.txt');
    fs.writeFileSync(file, 'x');
    // The tab names the file (`handed`), but the host opened it for an agent (`byHost`): no `personOpened`.
    const agentOpened = { pageId: 7, extensionId: 'reader', handed: { workspace, id: file } } as never;
    const ref = { workspace, id: file };
    await expect(revealAppFile(agentOpened, { ref })).rejects.toThrow(/only as the file a person opened/);
    await expect(openAppFileIn(agentOpened, { ref, app: 'vscode' })).rejects.toThrow(/only as the file a person opened/);
    await expect(openWithTarget(agentOpened, { ref })).rejects.toThrow(/only as the file a person opened/);
    expect(f.shown).toEqual([]);
    expect(f.openIn).not.toHaveBeenCalled();
    // The same file, opened by the person: revealed.
    await revealAppFile(handedPage(file), { ref });
    expect(f.shown).toEqual([file]);
  });

  it('Open in does not pass through a link out of the working copy, or to protected storage', async () => {
    f.capabilities.add('files:read');
    fs.mkdirSync(privatePasswordVaultDirectory(), { recursive: true });
    fs.writeFileSync(path.join(privatePasswordVaultDirectory(), 'key.bin'), 'canary');
    fs.symlinkSync(path.join(privatePasswordVaultDirectory(), 'key.bin'), path.join(f.root, 'keylink'));
    await expect(openAppFileIn(page(), { ref: { workspace, id: 'keylink' }, app: 'vscode' })).rejects.toThrow(/No file/);
    expect(f.openIn).not.toHaveBeenCalled();
  });

  it('Open in takes a link inside to what it points at, and says which program it needs', async () => {
    f.capabilities.add('files:read');
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'x');
    fs.symlinkSync(path.join(f.root, 'a.txt'), path.join(f.root, 'alias'));
    expect(await appFileHerePath(page(), { workspace, id: 'alias' })).toBe(path.join(f.root, 'a.txt'));
    await expect(openAppFileIn(page(), { ref: { workspace, id: 'a.txt' }, app: 'nope' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it("Open in opens a folder only: a file's programs are the host's file menu (@@@one-open-in)", async () => {
    f.capabilities.add('files:read');
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'x');
    await expect(openAppFileIn(page(), { ref: { workspace, id: 'a.txt' }, app: 'vscode' })).rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/opens a folder/) });
    expect(f.openIn).not.toHaveBeenCalled();
    // A chat's file is on no path of this computer: the host reads it by its link.
    expect(await appFileHerePath(page(), { chat: 'c-1', id: 'i-1' } as never)).toBeNull();
  });

  it('asks the page owner for the menu without handing it the file', async () => {
    f.embedder.mockResolvedValueOnce([{ id: 'finder', label: 'Finder' }]);
    expect(await appOpenInApps(page())).toEqual([{ id: 'finder', label: 'Finder' }]);
    expect(f.embedder).toHaveBeenCalledExactlyOnceWith(8, 'extensions.openInMenu', {});
  });

  it("Open in takes `.` as the working copy's own folder; there is no folder above to reveal it in", async () => {
    f.capabilities.add('files:read');
    await openAppFileIn(page(), { ref: { workspace, id: '.' }, app: 'vscode' });
    expect(f.openIn).toHaveBeenCalledWith({ app: 'vscode', path: f.root });
    expect(f.embedder).toHaveBeenCalledExactlyOnceWith(8, 'extensions.rememberOpenIn', 'vscode');
    // A program that fails to open is not remembered.
    f.embedder.mockClear();
    f.openIn.mockRejectedValueOnce(new Error('no such program'));
    await expect(openAppFileIn(page(), { ref: { workspace, id: '.' }, app: 'xcode' })).rejects.toMatchObject({ code: 'failed' });
    expect(f.embedder).not.toHaveBeenCalled();
    // Opened, but not remembered: still opened (no second launch offered), the miss only logged.
    f.embedder.mockRejectedValueOnce(new Error('settings store unavailable'));
    await expect(openAppFileIn(page(), { ref: { workspace, id: '.' }, app: 'xcode' })).resolves.toBeUndefined();
    expect(f.openIn).toHaveBeenLastCalledWith({ app: 'xcode', path: f.root });
    await expect(revealAppFile(page(), { ref: { workspace, id: '.' } })).rejects.toThrow(/No file/);
    expect(f.shown).toEqual([]);
  });
});

describe('App drafts in the account window', () => {
  beforeEach(() => {
    vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1');
    vi.stubEnv('GUGU_SERVER_MODE', '0');
  });
  afterEach(() => { setWindowWorkspaceRequest(null); });

  it('checks the grant before sending anything and distinguishes read, save and clear', async () => {
    const send = vi.fn().mockResolvedValueOnce('saved');
    setWindowWorkspaceRequest(send);
    const ref = { workspace, id: 'a.txt' };
    await expect(appFileDraft(page(), { ref })).rejects.toThrow(DENIED);
    expect(send).not.toHaveBeenCalled();
    f.capabilities.add('files:read');
    await expect(appFileDraft(page(), { ref })).resolves.toBe('saved');
    await appFileDraft(page(), { ref, text: 'new' });
    await appFileDraft(page(), { ref, text: null });
    const request = { accountId: 'account', kind: 'draft', ...ref };
    expect(send.mock.calls).toEqual([[{ ...request, call: {} }], [{ ...request, call: { text: 'new' } }], [{ ...request, call: { text: null } }]]);
  });

  it('keeps a remote draft on its machine and requires all-machines access', async () => {
    const send = vi.fn();
    setWindowWorkspaceRequest(send);
    f.capabilities.add('files:read');
    f.machine.mockResolvedValue({ deviceId: 'away', projectId: 'there' });
    const ref = { workspace, id: 'away.txt' };
    await expect(appFileDraft(page(), { ref })).rejects.toThrow(DENIED);
    f.capabilities.add('files:read:all-machines');
    f.remote.mockResolvedValueOnce({ there: true, value: 'there' });
    await expect(appFileDraft(page(), { ref })).resolves.toBe('there');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('working-copy drafts from the previous editor', () => {
  it('reads both stored path forms and writes only the normalized path after clearing both', async () => {
    const name = 'notes.md';
    const oldPath = path.join(f.root, name);
    const ref = { workspace, id: oldPath };
    editor.listBuffers.mockResolvedValue([
      { filePath: oldPath, content: 'previous editor draft' },
      { filePath: name, content: 'relative path draft' },
      { filePath: 'other.md', content: 'keep this' },
    ]);
    editor.clearBuffer.mockClear();
    editor.saveBuffer.mockClear();
    await expect(draftHere(ref, {})).resolves.toBe('previous editor draft');
    expect(editor.clearBuffer).not.toHaveBeenCalled();

    await draftHere(ref, { text: 'updated' });
    expect(editor.clearBuffer.mock.calls).toEqual([['p', 'w', oldPath], ['p', 'w', name]]);
    expect(editor.saveBuffer).toHaveBeenCalledExactlyOnceWith('p', 'w', name, 'updated', null, null);
    expect(editor.clearBuffer.mock.invocationCallOrder[1]).toBeLessThan(editor.saveBuffer.mock.invocationCallOrder[0]);
  });
});

describe('one draft for a file, in the Files tab and in the changes view', () => {
  type Row = { filePath: string; content: string; baseId: string | null; base: string | null };
  const rows = new Map<string, Row>();
  beforeEach(() => {
    rows.clear();
    editor.listBuffers.mockImplementation(async () => [...rows.values()]);
    editor.saveBuffer.mockImplementation(async (_p: string, _w: string, filePath: string, content: string, baseId: string | null, base: string | null) => { rows.set(filePath, { filePath, content, baseId, base }); });
    editor.saveBase.mockImplementation(async (_p: string, _w: string, filePath: string, baseId: string, base: string) => {
      const row = rows.get(filePath);
      if (row?.baseId === baseId) row.base = base;
    });
    editor.clearBuffer.mockImplementation(async (_p: string, _w: string, filePath: string) => { rows.delete(filePath); });
  });

  /** Both editors' stores over the keeper, and every call and answer that travelled. */
  async function editors() {
    const { editorBufferController } = await import('@main/core/editor/controller');
    const travelled: unknown[] = [];
    const over = (keeper: (call: DraftCall) => Promise<DraftReply>) => draftStore(async (call) => {
      const answer = await keeper(call);
      travelled.push(call, answer);
      return answer;
    });
    // The Files tab may name the file by its whole path.
    const ref = { workspace, id: path.join(f.root, 'one.md') };
    return { ref, travelled, files: over((call) => draftHere(ref, call)), changes: over((call) => editorBufferController.draft('p', 'w', 'one.md', call)) };
  }

  it('each reads what the other kept, and drops it for both', async () => {
    const { ref, files, changes } = await editors();
    await files.put('from files', 'a');
    await expect(changes.get()).resolves.toEqual({ text: 'from files', base: 'a' });
    await changes.put('from changes', 'b');
    await expect(files.get()).resolves.toEqual({ text: 'from changes', base: 'b' });
    await expect(draftHere(ref, {})).resolves.toBe('from changes');
    // A text written without its base asks nothing back: `files.draft(file, text)` answers as it did.
    await expect(draftHere(ref, { text: 'bare' })).resolves.toBeNull();
    await changes.clear();
    await expect(files.get()).resolves.toBeNull();
  });

  it('sends what the text was typed against once, and again after the other editor wrote', async () => {
    const { travelled, files, changes } = await editors();
    const bases = () => travelled.filter((sent) => typeof (sent as DraftCall | null)?.base === 'string').length;
    await files.put('a1', 'a');
    await files.put('a12', 'a');
    expect(bases()).toBe(1);
    await changes.put('b1', 'b');
    await files.put('a123', 'a');
    expect(bases()).toBe(3);
    await expect(changes.get()).resolves.toEqual({ text: 'a123', base: 'a' });
  });

  it('never hands a text what another text was typed against', async () => {
    const { ref, files } = await editors();
    await files.put('a1', 'a');
    // The other editor's write lands between this one's text and its base.
    await draftHere(ref, { text: 'b1', baseId: 'theirs' });
    await draftHere(ref, { base: 'a', baseId: 'mine' });
    await expect(files.get()).resolves.toEqual({ text: 'b1', base: null });
  });

  it('keeps a large file\'s draft from another computer: no call or answer holds both texts', async () => {
    const { overCallLimit } = await import('@shared/extensions/machine-call');
    const { travelled, files } = await editors();
    const base = 'x'.repeat(700 * 1024), text = `${base}typed`;
    await files.put(text, base);
    await expect(files.get()).resolves.toEqual({ text, base });
    for (const value of travelled) expect(overCallLimit('call', { method: 'filesDraft', args: {} }, value)).toBeNull();
  });

  it('reads the text a computer on an older version answers alone', async () => {
    await expect(draftStore(async () => 'kept there').get()).resolves.toEqual({ text: 'kept there', base: null });
  });
});

describe('reading a file outside the working copy', () => {
  it('previews both figures in an opened Markdown file, including a reference and a space in its name', async () => {
    f.capabilities.add('files:read');
    const file = path.join(outside, 'paper.md');
    const figures = path.join(outside, 'figures');
    fs.mkdirSync(figures);
    for (const name of ['test.png', 'a b.png', 'other.png']) fs.writeFileSync(path.join(figures, name), name);
    fs.writeFileSync(file, '![one](figures/test.png)\n\n![two][b]\n\n[b]: figures/a%20b.png\n\n[other](figures/other.png)');
    const preview = { pageId: 7, extensionId: 'workspace', handed: { workspace, id: file }, personOpened: true } as const;
    const read = (name: string) => readAppFile(preview, { ref: { workspace, id: path.join(figures, name).replaceAll('\\', '/') }, length: 100 });
    expect((await readAppFileText(preview, { ref: preview.handed })).entry.readOnly).toBe(true);
    for (const name of ['test.png', 'a b.png']) expect(Buffer.from((await read(name)).data).toString()).toBe(name);
    await expect(read('other.png')).rejects.toThrow(DENIED);
    fs.writeFileSync(file, '![three](figures/other.png)\n' + 'x'.repeat(300_000) + '\n![one](figures/test.png)');
    await readAppFileText(preview, { ref: preview.handed });
    await expect(read('test.png')).rejects.toThrow(DENIED);
    expect(Buffer.from((await read('other.png')).data).toString()).toBe('other.png');
    releaseWorkingCopies(preview.pageId);
    await expect(read('other.png')).rejects.toThrow(DENIED);
  });

  it('a page, or the agent working it, reads no absolute path it was not handed; the handed one reads, through a link too', async () => {
    f.capabilities.add('files:read');
    const file = path.join(outside, 'notes.md');
    fs.writeFileSync(file, 'outside');
    fs.symlinkSync(file, path.join(outside, 'link.md'));
    const agentPage = { pageId: 7, extensionId: 'reader', handed: null, asAgent: 'agent-of-someone' } as never;
    for (const named of [file, path.join(outside, 'link.md')]) {
      await expect(readAppFileText(page(), { ref: { workspace, id: named } })).rejects.toThrow(DENIED);
      await expect(readAppFileText(agentPage, { ref: { workspace, id: named } })).rejects.toThrow(DENIED);
      const handed = { pageId: 7, extensionId: 'reader', handed: { workspace, id: named }, personOpened: true } as never;
      expect((await readAppFileText(handed, { ref: { workspace, id: named } })).content).toBe('outside');
    }
  });

  it('a link in the working copy to a file outside is not followed, by the page or for the file it was handed', async () => {
    f.capabilities.add('files:read');
    const key = path.join(outside, 'id_ed25519');
    fs.writeFileSync(key, 'canary');
    fs.symlinkSync(key, path.join(f.root, 'keys.txt'));
    await expect(readAppFileText(page(), { ref: { workspace, id: 'keys.txt' } })).rejects.toThrow(/outside this workspace/);
    const named = path.join(f.root, 'keys.txt');
    const handed = { pageId: 7, extensionId: 'reader', handed: { workspace, id: named }, personOpened: true } as never;
    await expect(readAppFileText(handed, { ref: { workspace, id: named } })).rejects.toThrow(/outside this workspace/);
  });
});

describe('saving a file', () => {
  it('a file outside the working copy, handed to the page, saves with no capability', async () => {
    const file = path.join(outside, 'mine.txt');
    fs.writeFileSync(file, 'outside');
    const handed = { pageId: 7, extensionId: 'reader', handed: { workspace, id: file }, personOpened: true } as never;
    let saved = '';
    await downloadAppFile(handed, { ref: { workspace, id: file } }, null, undefined, (at) => { saved = at; });
    expect(saved).toBe(f.dialogFile);
    expect(fs.readFileSync(f.dialogFile, 'utf8')).toBe('outside');
  });

  it('a file an App page saves is remembered as on this computer, like the menu\'s Download', async () => {
    const recorded: string[] = [];
    setFolderFileActions(async () => [], async () => [], async (at) => { recorded.push(at); });
    const file = path.join(outside, 'kept.txt');
    fs.writeFileSync(file, 'kept');
    const handed = { pageId: 7, extensionId: 'reader', handed: { workspace, id: file }, personOpened: true } as never;
    await downloadAppFile(handed, { ref: { workspace, id: file } }, null);
    expect(recorded).toEqual([f.dialogFile]);
  });
});

describe('watching through a link', () => {
  it('a folder link out of the working copy is not watched', async () => {
    f.capabilities.add('files:read');
    fs.symlinkSync(outside, path.join(f.root, 'outlink'));
    await expect(watchAppFolder(page(), { workspace }, 'outlink', () => undefined)).rejects.toThrow(/outside this working copy/);
  });
});

// gugu-dev#1623: the desktop's saveFile (a chat attachment's Download, a preview's, a session output's) is this same save
// dialog and write; an `<a download>` handed to Electron showed no dialog and wrote nothing.
describe('saveBytesAs: bytes the window holds, saved where the person says', () => {
  it('writes the bytes at the path the save dialog returns', async () => {
    const bytes = new TextEncoder().encode('# dl-1127\nAttachment download repro.\n');
    await expect(saveBytesAs({} as Keeping, null, 'dl-1127.md', bytes)).resolves.toBe(f.dialogFile);
    expect(new Uint8Array(fs.readFileSync(f.dialogFile))).toEqual(bytes);
    // A bare name opened in the app's data folder on Windows, and a plain Save hid the file there.
    expect(f.saveAskedAt).toBe(path.join('/downloads-of-downloads', 'dl-1127.md'));
  });

  it('keeps the dialog in Downloads when the name carries a path', async () => {
    await saveBytesAs({} as Keeping, null, '../../outside/dl-1127.md', new Uint8Array([1]));
    expect(f.saveAskedAt).toBe(path.join('/downloads-of-downloads', 'dl-1127.md'));
  });

  it('writes nothing and says null when the person cancels', async () => {
    f.cancelSave = true;
    await expect(saveBytesAs({} as Keeping, null, 'dl-1127.md', new Uint8Array([1, 2, 3]))).resolves.toBeNull();
    expect(fs.existsSync(f.dialogFile)).toBe(false);
  });
});
