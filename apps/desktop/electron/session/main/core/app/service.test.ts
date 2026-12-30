import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import type { ContentMenuEntry } from '@shared/content-context-menu';
import { setSessionHostCopy } from '@main/core/host-copy';
import { hostCatalog } from '../../../../../shared/host-localization';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  exec: vi.fn(),
  getVersion: vi.fn(() => '1.1.27'),
  openExternal: vi.fn(),
  openPath: vi.fn(),
  showItemInFolder: vi.fn(),
  showSaveDialog: vi.fn(),
  showMenu: vi.fn<(items: ContentMenuEntry[], position: unknown) => void>(),
  eventEmit: vi.fn(),
  checkBundle: vi.fn<(id: string) => Promise<boolean>>(),
  checkAppName: vi.fn<(name: string) => Promise<boolean>>(),
  checkCommand: vi.fn<(command: string) => Promise<boolean>>(),
  checkMdfind: vi.fn<(query: string) => Promise<boolean>>(),
  checkVisualStudio: vi.fn<() => Promise<boolean>>(),
  logError: vi.fn(),
  // @@@electron44-clipboard (#4394) — 必须 resolve 一个 Promise:electron 44 起 clipboard.writeText
  // 是异步的,产品码会 await / .catch 它。mock 返回 undefined 就是拿旧同步 API 的口径当真值,
  // 会把「产品码正确处理了异步」判成失败。
  clipboardWriteText: vi.fn(async () => {}),
  settings: {} as Record<string, unknown>,
  settingsUpdate: vi.fn(),
}));

vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>();
  // A 16-core machine: the installed-program check runs its cap of four at once.
  return { ...os, homedir: vi.fn(os.homedir), availableParallelism: () => 16 };
});

vi.mock('node:child_process', () => ({
  exec: mocks.exec,
}));

vi.mock('./file-handlers', () => ({ revealFile: mocks.showItemInFolder }));

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => ''),
    getVersion: mocks.getVersion,
    getPath: (name: string) => join(testHome, name),
    quit: vi.fn(),
  },
  clipboard: {
    writeText: mocks.clipboardWriteText,
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: mocks.showSaveDialog,
  },
  shell: {
    openExternal: mocks.openExternal,
    openPath: mocks.openPath,
  },
}));

vi.mock('../context-menu/content-context-menu', () => ({ showContentContextMenu: mocks.showMenu }));

vi.mock('@main/app/window', () => ({
  getMainWindow: vi.fn(),
  dialogWindowFor: (asker: unknown) => asker,
}));

vi.mock('@main/db/client', () => ({
  db: {},
}));

vi.mock('@main/db/schema', () => ({
  sshConnections: {},
}));

vi.mock('@main/core/settings/settings-service', () => ({
  appSettingsService: {
    get: async (key: string) => mocks.settings[key],
    update: async (key: string, value: unknown) => { mocks.settingsUpdate(key, value); mocks.settings[key] = value; },
  },
}));

vi.mock('@main/lib/events', () => ({
  events: {
    emit: mocks.eventEmit,
    on: vi.fn(() => vi.fn()),
  },
}));

vi.mock('@main/lib/logger', () => ({
  log: {
    error: mocks.logError,
  },
}));

vi.mock('../../../../foundation/external-tool-env', () => ({
  buildExternalToolEnv: () => ({}),
}));

vi.mock('./utils', async importOriginal => ({
  ...(await importOriginal<typeof import('./utils')>()),
  checkMacApp: mocks.checkBundle,
  checkMacAppByName: mocks.checkAppName,
  checkCommand: mocks.checkCommand,
  checkMacMdfindQuery: mocks.checkMdfind,
  checkWindowsVisualStudio: mocks.checkVisualStudio,
}));

const filePathsRoot = await mkdtemp(join(await realpath(tmpdir()), 'gugu-app-paths-'));
afterAll(() => rm(filePathsRoot, { recursive: true, force: true }));
const testHome = join(filePathsRoot, 'home');
await mkdir(testHome);
vi.mocked(homedir).mockReturnValue(testHome);

const { appService, PathNotOnThisComputer } = await import('./service');

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    ...originalPlatform,
    value: platform,
  });
}

describe('AppService.saveTextFile', () => {
  it('offers the ACP transcript in Downloads and writes nothing on cancel', async () => {
    const title = 'Export parsed transcript';
    const defaultPath = 'session-transcript.json';
    const filePath = join(testHome, 'cancelled.json');
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath });
    await expect(appService.saveTextFile({ title, defaultPath, content: '[]' })).resolves.toBeNull();
    expect(mocks.showSaveDialog).toHaveBeenLastCalledWith({
      title, defaultPath: join(testHome, 'downloads', defaultPath),
      filters: [{ name: 'JSON', extensions: ['json'] }, { name: 'All files', extensions: ['*'] }],
    });
    await expect(readFile(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('says where the person picked, in Downloads first, and leaves the writing to whoever holds the file', async () => {
    const filePath = join(testHome, 'chosen.guguext');
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath });
    await expect(appService.askSavePath({ defaultPath: 'demo-1.0.0.guguext' })).resolves.toBe(filePath);
    expect(mocks.showSaveDialog).toHaveBeenLastCalledWith({
      title: undefined, defaultPath: join(testHome, 'downloads', 'demo-1.0.0.guguext'),
      filters: [{ name: 'GUGUEXT', extensions: ['guguext'] }, { name: 'All files', extensions: ['*'] }],
    });
    await expect(readFile(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('AppService: the program last opened from 「Open in」', () => {
  beforeEach(() => {
    mocks.settingsUpdate.mockClear();
    // A row the removed Tools card wrote: its hidden list is ignored.
    mocks.settings = { openIn: { default: 'finder', hidden: ['xcode'] }, terminal: { enabled: false } };
  });

  it('is remembered once, and heads the menu, which lists every detected program', async () => {
    const scan = vi.spyOn(appService, 'checkInstalledApps').mockResolvedValue({ finder: true, xcode: true, antigravity: true, terminal: true });
    onTestFinished(() => scan.mockRestore());
    expect((await appService.openInMenu()).map((app) => app.id)).toEqual(['finder', 'xcode', 'antigravity']);
    await appService.rememberOpenIn('antigravity');
    await appService.rememberOpenIn('antigravity');
    expect(mocks.settingsUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.settingsUpdate).toHaveBeenCalledWith('openIn', expect.objectContaining({ default: 'antigravity' }));
    expect((await appService.openInMenu()).map((app) => app.id)).toEqual(['antigravity', 'finder', 'xcode']);
  });
});

describe('AppService.openIn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setPlatform('win32');
    mocks.openPath.mockResolvedValue('');
    mocks.exec.mockImplementation(
      (_command: string, _options: object, callback: (error: Error | null) => void) => {
        callback(null);
      }
    );
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  });

  /**
   * ⚠️ 这三条走**真**文件系统,不 mock `stat` —— 分支判据就是「这个路径到底是不是目录」,
   * 把它 mock 掉等于把被测的那句话换成常量。`node:fs/promises` 本文件也确实没 mock。
   */
  async function makeTempDir(): Promise<string> {
    return mkdtemp(join(await realpath(tmpdir()), 'gugu-openin-'));
  }

  it('目录 → shell.openPath 打开它本身,不走 shell 命令', async () => {
    const dir = await makeTempDir();
    try {
      await appService.openIn({ app: 'finder', path: dir });

      expect(mocks.openPath).toHaveBeenCalledWith(dir);
      expect(mocks.showItemInFolder).not.toHaveBeenCalled();
      expect(mocks.exec).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('别的程序开文件:在文件所在目录里跑,拿到的是文件', async () => {
    setPlatform('darwin');
    const dir = await makeTempDir();
    const file = join(dir, 'notes.json');
    mocks.exec.mockImplementation((_command: string, _options: unknown, done: (error: null) => void) => done(null));
    try {
      await writeFile(file, '{}');
      await appService.openIn({ app: 'vscode', path: file });
      const [command, options] = mocks.exec.mock.calls.at(-1) as [string, { cwd: string }];
      expect(options.cwd).toBe(dir);
      expect(command).toContain(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('终端开文件:拿到的是所在目录,❌ 文件(macOS 的 open -a Terminal <文件> 会运行它)', async () => {
    setPlatform('darwin');
    const dir = await makeTempDir();
    const file = join(dir, 'run-me.sh');
    mocks.exec.mockImplementation((_command: string, _options: unknown, done: (error: null) => void) => done(null));
    try {
      await writeFile(file, 'echo hi');
      await appService.openIn({ app: 'terminal', path: file });
      const [command, options] = mocks.exec.mock.calls.at(-1) as [string, { cwd: string }];
      expect(options.cwd).toBe(dir);
      expect(command).toContain(dir);
      expect(command).not.toContain('run-me.sh');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('Windows: the command starts in the home folder, and the folder is only ever a quoted argument', async () => {
    const root = await makeTempDir();
    const dir = join(root, "a;b & $' %OS%");
    const quoted = (path: string) => `"${path.replaceAll('%', '"^%"')}"`;
    try {
      await mkdir(dir);
      for (const app of ['terminal', 'vscode'] as const) await appService.openIn({ app, path: dir });
      const calls = mocks.exec.mock.calls as [string, { cwd: string }][];
      expect(calls.map(([command, options]) => [command, options.cwd])).toEqual([
        [`wt -d ${quoted(dir.replace(';', '\\;'))} || start "" /d ${quoted(dir)} "%ComSpec%"`, testHome],
        [`code ${quoted(dir)} || code-insiders ${quoted(dir)}`, testHome],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('走 URL 的终端(Warp)开文件:URL 里也是所在目录,❌ 文件', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'run-me.sh');
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    try {
      await writeFile(file, 'echo hi');
      await appService.openIn({ app: 'warp', path: file });
      expect(mocks.openExternal).toHaveBeenLastCalledWith(`warp://action/new_window?path=${encodeURIComponent(dir)}`);
    } finally {
      platform.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('文件 → 在所在目录里选中它,❌ 不用系统默认程序打开', async () => {
    // 这条是回归守卫。`shell.openPath(文件)` 的语义是「用系统默认程序打开这个文件」——
    // owner 实机点「用 Finder 打开」,macOS 按 .json 的默认程序把 Cursor 拉起来了。
    // 文件面板开始把**文件**路径传进来之后才暴露;以前只喂目录,所以一直看着是对的。
    const dir = await makeTempDir();
    const file = join(dir, 'notes.json');
    try {
      await writeFile(file, '{}');

      await appService.openIn({ app: 'finder', path: file });

      expect(mocks.showItemInFolder).toHaveBeenCalledWith(file);
      expect(mocks.openPath).not.toHaveBeenCalled();
      expect(mocks.exec).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a path that is not on this computer is said to be missing, and nothing is shown', async () => {
    const dir = await makeTempDir();
    try {
      const error = await appService.openIn({ app: 'finder', path: join(dir, 'gone') }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PathNotOnThisComputer);
      expect(mocks.showItemInFolder).not.toHaveBeenCalled();
      expect(mocks.openPath).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a relative path is refused, never resolved against the app\'s own folder', async () => {
    await expect(appService.openIn({ app: 'finder', path: 'Applications' })).rejects.toThrow(/absolute/);
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it('a macOS app (a folder that runs) is only shown, never opened — also through a link to it', async () => {
    const dir = await makeTempDir();
    const bundle = join(dir, 'Tool.app');
    const renamed = join(dir, 'Renamed');
    const link = join(dir, 'Shortcut');
    try {
      await mkdir(join(bundle, 'Contents'), { recursive: true });
      await writeFile(join(bundle, 'Contents', 'Info.plist'), '<plist/>');
      await mkdir(join(renamed, 'Contents'), { recursive: true });
      await writeFile(join(renamed, 'Contents', 'Info.plist'), '<plist/>');
      await symlink(bundle, link);
      for (const target of [bundle, renamed, link]) await appService.openIn({ app: 'finder', path: target });
      expect(mocks.showItemInFolder.mock.calls).toEqual([[bundle], [renamed], [link]]);
      expect(mocks.openPath).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('目录打不开时响亮报错,不吞掉 Electron 给的原因', async () => {
    const dir = await makeTempDir();
    try {
      mocks.openPath.mockResolvedValueOnce('Path does not exist');

      await expect(appService.openIn({ app: 'finder', path: dir })).rejects.toThrow(
        'Path does not exist'
      );
      expect(mocks.openPath).toHaveBeenCalledWith(dir);
      expect(mocks.exec).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('AppService.showItemInFolder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes the resolved path to the system file manager', async () => {
    await appService.showItemInFolder(testHome);

    expect(mocks.showItemInFolder).toHaveBeenCalledWith(testHome);
  });

  it('rejects paths outside the user home directory', async () => {
    await expect(appService.showItemInFolder(filePathsRoot)).rejects.toThrow(
      'Path must be inside the user home directory'
    );
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });
});

// The picture in a message, read by this machine and by other computers showing its sessions: a file named like an image
// that links to one that is not (a key under ~/.ssh) is refused, never handed out as base64.
describe('AppService.readUserImageDataUrl', () => {
  it('reads an image under home, and refuses an image-named link to a file that is not one', async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(testHome, 'images-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(dir, 'id_rsa'), '-----BEGIN OPENSSH PRIVATE KEY-----\n');
    await symlink(join(dir, 'id_rsa'), join(dir, 'a.png'));
    await symlink(join(dir, 'shot.png'), join(dir, 'b.png'));

    await expect(appService.readUserImageDataUrl(join(dir, 'shot.png'))).resolves.toEqual({ dataUrl: 'data:image/png;base64,iVBORw==' });
    await expect(appService.readUserImageDataUrl(join(dir, 'b.png'))).resolves.toEqual({ dataUrl: 'data:image/png;base64,iVBORw==' });
    await expect(appService.readUserImageDataUrl(join(dir, 'a.png'))).rejects.toThrow('Not an image path');
  });
});

/**
 * #7191 PR 审查:「用系统默认程序打开」/「用 Office 软件打开」走 openPath,而它只认 home ——
 * 外接盘、/opt 上的工作区里的文件,给出的下一步永远打不开。系统临时目录在 home 外(上面 showItemInFolder
 * 那条已经这么用),拿它当一个 home 外的工作区。真文件系统,不 mock realpath。
 */
describe('AppService.openPath 与工作区', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openPath.mockResolvedValue('');
  });

  async function outsideHomeWorkspace(): Promise<{ root: string; file: string }> {
    const root = await mkdtemp(join(filePathsRoot, 'workspace-'));
    const file = join(root, '报表.xlsx');
    await writeFile(file, 'x');
    return { root, file };
  }

  it('home 外的工作区:说出工作区就能打开它里面的文件', async () => {
    const { root, file } = await outsideHomeWorkspace();
    try {
      await appService.openPath(file, root);
      expect(mocks.openPath).toHaveBeenCalledWith(file);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('不说工作区:照旧只认 home', async () => {
    const { root, file } = await outsideHomeWorkspace();
    try {
      await expect(appService.openPath(file)).rejects.toThrow('Path must be inside the user home directory');
      expect(mocks.openPath).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('说了工作区,但文件在它外面(也在 home 外):拒绝', async () => {
    const a = await outsideHomeWorkspace();
    const b = await outsideHomeWorkspace();
    try {
      await expect(appService.openPath(b.file, a.root)).rejects.toThrow('Path must be inside the user home directory');
      expect(mocks.openPath).not.toHaveBeenCalled();
    } finally {
      await rm(a.root, { recursive: true, force: true });
      await rm(b.root, { recursive: true, force: true });
    }
  });
});

describe('AppService.showTerminalContextMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('copies the exact selected terminal text without trimming whitespace', () => {
    appService.showTerminalContextMenu({
      requestId: 'request-1',
      selectionText: '  indented value\n',
      x: 10,
      y: 20,
    });

    const template = mocks.showMenu.mock.calls[0]?.[0];
    const copyItem = template?.find((item) => item.type !== 'separator' && item.label === 'Copy');

    expect((copyItem?.type !== 'separator' && copyItem?.enabled)).toBe(true);
    copyItem?.click?.();

    expect(mocks.clipboardWriteText).toHaveBeenCalledWith('  indented value\n');
  });

  it('offers the one link menu, terminal actions and host menu coordinates', () => {
    setSessionHostCopy(hostCatalog('en-US').sessionHost);
    appService.showTerminalContextMenu({ requestId: 'terminal', selectionText: '', linkText: ' https://example.com/ ', x: 10.2, y: 20.8 });
    const template = mocks.showMenu.mock.calls[0]![0];
    expect(template.map(item => item.type === 'separator' ? item.type : item.label)).toEqual([
      'Copy', 'Paste', 'separator', 'Select All', 'Clear', 'separator', 'Open in Gugu Browser', 'Open in System Browser', 'Copy Link',
    ]);
    expect((template[0]!.type !== 'separator' && template[0]!.enabled)).toBe(false);
    template[8]!.click?.();
    expect(mocks.clipboardWriteText).toHaveBeenCalledWith('https://example.com/');
    for (const index of [1, 3, 4, 6]) template[index]!.click?.();
    expect(mocks.eventEmit.mock.calls.map(call => call[1])).toEqual([
      { requestId: 'terminal', action: 'paste' }, { requestId: 'terminal', action: 'select-all' }, { requestId: 'terminal', action: 'clear' },
      { requestId: 'terminal', action: 'open-link' },
    ]);
    expect(mocks.showMenu.mock.calls[0]![1]).toEqual({ window: undefined, x: 10, y: 21 });
  });
});

it('checks installed apps in probe order and shares a scan until the cache expires', async () => {
  const startedAt = new Date('2026-01-01T00:00:00Z');
  const rejectedProbe = new Error('fixture Xcode lookup failed');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(startedAt);
  setPlatform('darwin');
  mocks.checkBundle.mockImplementation(async id => {
    if (id === 'com.apple.dt.Xcode') throw rejectedProbe;
    return id === 'com.microsoft.VSCodeInsiders';
  });
  mocks.checkAppName.mockImplementation(async name => name === 'Ghostty');
  mocks.checkCommand.mockImplementation(async command => command === 'cursor');
  mocks.checkMdfind.mockImplementation(async query => query.includes('*Canary*'));
  mocks.checkVisualStudio.mockResolvedValue(true);

  try {
    const scan = appService.checkInstalledApps();
    expect(appService.checkInstalledApps()).toBe(scan);
    expect(await scan).toMatchObject({
      finder: true, vscode: true, ghostty: true, cursor: true,
      'android-studio-canary': true, xcode: false, 'visual-studio': false,
    });
    const bundles = mocks.checkBundle.mock.calls.map(([id]) => id);
    expect(bundles.indexOf('com.microsoft.VSCode')).toBeLessThan(bundles.indexOf('com.microsoft.VSCodeInsiders'));
    expect(mocks.checkAppName).not.toHaveBeenCalledWith('Visual Studio Code');
    expect(mocks.checkCommand).not.toHaveBeenCalledWith('code');
    expect(mocks.checkAppName).toHaveBeenCalledWith('Ghostty');
    expect(mocks.checkCommand).toHaveBeenCalledWith('cursor');
    expect(mocks.checkMdfind).toHaveBeenCalledWith(expect.stringContaining('*Canary*'));
    expect(mocks.checkVisualStudio).not.toHaveBeenCalled();
    expect(mocks.logError).toHaveBeenCalledWith('Error checking installed app xcode:', rejectedProbe);

    setPlatform('win32');
    vi.setSystemTime(startedAt.getTime() + 5 * 60 * 1000);
    const next = appService.checkInstalledApps();
    expect(next).not.toBe(scan);
    expect(await next).toMatchObject({ finder: true, xcode: false, 'visual-studio': true });
    expect(mocks.checkCommand).toHaveBeenCalledWith('devenv');
    expect(mocks.checkVisualStudio).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  }
});

it('checks a few programs at once: faster than one after another, without a process per program at once', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
  setPlatform('darwin');
  const pending: Array<() => void> = [];
  mocks.checkBundle.mockReset();
  mocks.checkBundle.mockImplementation(() => new Promise<boolean>((resolve) => { pending.push(() => resolve(false)) }));
  mocks.checkAppName.mockImplementation(async () => false);
  mocks.checkCommand.mockImplementation(async () => false);
  mocks.checkMdfind.mockImplementation(async () => false);
  try {
    const scan = appService.checkInstalledApps();
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Several programs' first probes have started before any answered, and no more than the cap.
    expect(pending).toHaveLength(4);
    mocks.checkBundle.mockImplementation(async () => false);
    while (pending.length) pending.shift()!();
    expect(await scan).toMatchObject({ finder: true, vscode: false });
  } finally {
    vi.useRealTimers();
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  }
});
