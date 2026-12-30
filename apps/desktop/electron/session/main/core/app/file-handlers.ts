import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';
import { shell } from 'electron';
import { sessionHostCopy } from '../host-copy';
import { windowsSystemProgram } from '@gugu/core/local/childProcess';
import { execFileCommand, execFileOutput } from './utils';

/**
 * @@@file-handlers - 「用…打开」一个文件:列的是这台电脑上**能打开这种文件**的程序,由系统自己说(owner 12-06 起,
 * yangchichi 报 Word 文件推荐了 Cursor)。❌ 手写扩展名 → 程序的表;❌ 拿项目/文件夹那张 IDE 清单(openInApps.ts)来开文件。
 * - macOS:LaunchServices(NSWorkspace URLForApplicationToOpenURL + URLsForApplicationsToOpenURL),按 bundle id 合并副本,打开时仍核对 .app 路径;
 * - Windows:Shell 的 SHAssocEnumHandlers(推荐的那些),id = 它的 GetName,打开走它自己的 Invoke(商店 App 也能开);
 * - Linux:GIO(gio info 查类型,还没下载的按后缀查 mime/globs2;gio mime 列默认程序和登记了这个类型的程序),id = .desktop 文件路径,用 gio launch 打开。
 * 默认程序排第一。打开时 id 必须是这一刻系统对这个文件说的那些之一:渲染层不能借它起任意程序。
 */
interface FileHandler {
  /** Where the program is: a macOS .app, a Windows exe, a Linux .desktop file. */
  id: string;
  label: string;
}

/** A menu, not a catalog: the default and the next few the system ranks highest. */
const MAX_HANDLERS = 8;
const FRESH_MS = 5 * 60 * 1_000;
const cache = new Map<string, { at: number; handlers: Promise<FileHandler[]> }>();

// A type lookup must not supply the authorization to open a program on the downloaded file.
export function handlersForDownload(name: string): Promise<FileHandler[]> {
  const ext = extname(name).toLowerCase();
  return ext ? cachedHandlers('download:' + ext, () => handlersForType(ext)) : Promise.resolve([]);
}

async function handlersForType(ext: string): Promise<FileHandler[]> {
  if (process.platform === 'win32') return windowsHandlers('sample' + ext);
  // GIO types an empty file `application/x-zerosize` whatever its name: the suffix's type comes from its glob instead.
  if (process.platform === 'linux') return linuxHandlers({ mime: await linuxTypeOf(ext) });
  // LaunchServices needs a real directory entry. Use only the suffix, never user bytes.
  const dir = await mkdtemp(join(tmpdir(), 'gugu-file-type-'));
  const sample = join(dir, 'sample' + ext);
  try {
    await writeFile(sample, '', { flag: 'wx', mode: 0o600 });
    try { return await readHandlers(sample, process.platform); }
    finally { await unlink(sample); }
  } finally { await rmdir(dir); }
}

export function fileHandlers(path: string, platform: NodeJS.Platform = process.platform): Promise<FileHandler[]> {
  if (!isAbsolute(path)) return Promise.reject(new Error('A file is named by its absolute path'));
  const ext = extname(path).toLowerCase();
  return cachedHandlers(ext && `${platform}:${ext}`, () => readHandlers(path, platform));
}

function cachedHandlers(key: string, read: () => Promise<FileHandler[]>): Promise<FileHandler[]> {
  const kept = key ? cache.get(key) : undefined;
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.handlers;
  const handlers = read().then((list) => dedupe(list).slice(0, MAX_HANDLERS));
  if (key) {
    cache.set(key, { at: Date.now(), handlers });
    handlers.catch(() => { if (cache.get(key)?.handlers === handlers) cache.delete(key); });
  }
  return handlers;
}

// Electron's macOS implementation can enter an NSAlert modal loop when Finder is unavailable.
// Let the system selector wait in a child process, with a bound on the file publication lock.
export async function revealFile(path: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!isAbsolute(path)) throw new Error('A file is named by its absolute path');
  if (platform !== 'darwin') return shell.showItemInFolder(path);
  try {
    await execFileCommand('/usr/bin/open', ['-R', path], { timeout: 5_000 });
    // LaunchServices can accept a reveal even though the session has no Finder to show it.
    await execFileCommand('/usr/bin/osascript', ['-l', 'JavaScript', '-e', FINDER_RUNNING], { timeout: 2_000 });
  }
  catch (cause) { throw new Error(sessionHostCopy().finderFailed, { cause }); }
}

export async function openFileWith(args: { path: string; handler: string }, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!isAbsolute(args.path)) throw new Error('A file is named by its absolute path');
  const offered = dedupe(await readHandlers(args.path, platform)).slice(0, MAX_HANDLERS);
  if (!offered.some((handler) => handler.id === args.handler)) throw new Error('This program is not one the system offers for this file');
  if (platform === 'darwin') return execFileCommand('open', ['-a', args.handler, args.path]);
  if (platform === 'win32') return windowsScript({ GUGU_OPEN_WITH_PATH: args.path, GUGU_OPEN_WITH_EXTENSION: extname(args.path), GUGU_OPEN_WITH_HANDLER: args.handler }).then(() => undefined);
  return execFileCommand('gio', ['launch', args.handler, args.path]);
}

function readHandlers(path: string, platform: NodeJS.Platform): Promise<FileHandler[]> {
  if (platform === 'darwin') return macHandlers(path);
  if (platform === 'win32') return windowsHandlers(path);
  if (platform === 'linux') return linuxHandlers({ path });
  return Promise.resolve([]);
}

function dedupe(list: FileHandler[]): FileHandler[] {
  const seen = new Set<string>();
  return list.filter((handler) => !seen.has(handler.id) && seen.add(handler.id));
}

const FINDER_RUNNING = `
ObjC.import('AppKit')
const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.finder')
if (!(Number(running.count) > 0)) throw Error('Finder unavailable')
`;

const MAC_SCRIPT = `
ObjC.import('AppKit')
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0])
  const workspace = $.NSWorkspace.sharedWorkspace
  const files = $.NSFileManager.defaultManager
  const out = []
  const add = (app, preferred) => {
    if (!app || app.isNil()) return
    const path = ObjC.unwrap(app.path)
    const bundle = $.NSBundle.bundleWithURL(app)
    const identifier = bundle && !bundle.isNil() ? ObjC.unwrap(bundle.bundleIdentifier) : null
    out.push({ id: path, identifier, preferred, label: ObjC.unwrap(files.displayNameAtPath(path)).replace(/\\.app$/, '') })
  }
  add(workspace.URLForApplicationToOpenURL(url), true)
  const all = workspace.URLsForApplicationsToOpenURL(url)
  for (let i = 0; i < all.count; i++) add(all.objectAtIndex(i), false)
  return JSON.stringify(out)
}
`;

async function macHandlers(path: string): Promise<FileHandler[]> {
  const output = await execFileOutput('osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT, path], { timeout: 10_000 });
  // LaunchServices can return several installed copies with different paths. Preserve
  // its default and rank, preferring the Applications copy within a non-default group.
  type Candidate = FileHandler & { identifier?: string | null; preferred: boolean };
  const apps = new Map<string, Candidate>();
  for (const entry of JSON.parse(output) as Candidate[]) {
    const key = entry.identifier?.toLowerCase() || entry.id;
    const previous = apps.get(key);
    if (!previous || (!previous.preferred && !previous.id.startsWith('/Applications/') && entry.id.startsWith('/Applications/'))) {
      apps.set(key, entry);
    }
  }
  return [...apps.values()].map(({ id, label }) => ({ id, label }));
}

// SHAssocEnumHandlers lists the default first. A handler is named by GetName (a desktop program's exe, a Store App's own id)
// and opens the file through its own Invoke, so a Store App (Photos, Notepad) opens as Explorer's Open with opens it.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class GuguAssoc {
  [ComImport, Guid("F04061AC-1659-4a3f-A954-775AA57FC083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAssocHandler {
    [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
    [PreserveSig] int IsRecommended();
    [PreserveSig] int MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string description);
    [PreserveSig] int Invoke(IntPtr dataObject);
  }
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumAssocHandlers {
    [PreserveSig] int Next(uint count, [Out, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.Interface, SizeParamIndex = 0)] IAssocHandler[] items, out uint fetched);
  }
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    [PreserveSig] int BindToHandler(IntPtr bindContext, ref Guid handler, ref Guid iid, out IntPtr result);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHAssocEnumHandlers(string extension, int filter, out IEnumAssocHandlers handlers);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHCreateItemFromParsingName(string path, IntPtr bindContext, ref Guid iid, out IShellItem item);
  static IEnumerable<KeyValuePair<string, IAssocHandler>> Each(string extension) {
    IEnumAssocHandlers handlers;
    Marshal.ThrowExceptionForHR(SHAssocEnumHandlers(extension, 1, out handlers));
    var one = new IAssocHandler[1]; uint fetched;
    while (handlers.Next(1, one, out fetched) == 0 && fetched == 1) {
      string name, label;
      if (one[0].GetName(out name) == 0 && one[0].GetUIName(out label) == 0 && name != null && label != null) yield return new KeyValuePair<string, IAssocHandler>(name + "\t" + label, one[0]);
    }
  }
  public static string[] List(string extension) {
    var found = new List<string>();
    foreach (var handler in Each(extension)) found.Add(handler.Key);
    return found.ToArray();
  }
  public static void Open(string path, string extension, string name) {
    foreach (var handler in Each(extension)) {
      if (handler.Key.Split('\t')[0] != name) continue;
      Guid shellItem = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), dataObjectHandler = new Guid("B8C0BD9F-ED24-455c-83E6-D5390C4FE8C4"), dataObject = new Guid("0000010e-0000-0000-C000-000000000046");
      IShellItem item; IntPtr data;
      Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(path, IntPtr.Zero, ref shellItem, out item));
      Marshal.ThrowExceptionForHR(item.BindToHandler(IntPtr.Zero, ref dataObjectHandler, ref dataObject, out data));
      try { Marshal.ThrowExceptionForHR(handler.Value.Invoke(data)); } finally { Marshal.Release(data); }
      return;
    }
    throw new Exception("No program named " + name + " opens " + extension);
  }
}
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if ($env:GUGU_OPEN_WITH_HANDLER) { [GuguAssoc]::Open($env:GUGU_OPEN_WITH_PATH, $env:GUGU_OPEN_WITH_EXTENSION, $env:GUGU_OPEN_WITH_HANDLER) }
else { [GuguAssoc]::List($env:GUGU_OPEN_WITH_EXTENSION) | ForEach-Object { $_ } }
`;

function windowsScript(env: NodeJS.ProcessEnv): Promise<string> {
  // powershell.exe itself, ❌ through cmd.exe: a timeout kills only the shell and leaves powershell running.
  return execFileOutput(windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], { timeout: 20_000, env });
}

async function windowsHandlers(path: string): Promise<FileHandler[]> {
  const extension = extname(path);
  if (!extension) return [];
  const output = await windowsScript({ GUGU_OPEN_WITH_EXTENSION: extension });
  return output.split(/\r?\n/).flatMap((line) => {
    const [id, label] = line.split('\t');
    return id?.trim() && label?.trim() ? [{ id: id.trim(), label: label.trim() }] : [];
  });
}

// GIO is what the desktop itself asks (a file manager's Open With): the file's type, then the default for it (mimeapps.list)
// and the programs whose desktop entries say they open it. Its lines are read in the C locale; the ids end each line.
async function linuxHandlers(file: { path: string } | { mime: string | null }): Promise<FileHandler[]> {
  const env = { LC_ALL: 'C' };
  const mime = 'mime' in file ? file.mime
    : (await execFileOutput('gio', ['info', '-a', 'standard::content-type', file.path], { timeout: 10_000, env })).match(/standard::content-type:\s*(\S+)/)?.[1];
  if (!mime) return [];
  const listed = await execFileOutput('gio', ['mime', mime], { timeout: 10_000, env });
  const ids = new Set([...listed.matchAll(/(\S+\.desktop)\s*$/gm)].map((match) => match[1]!));
  const dirs = xdgDataDirs().map((dir) => join(dir, 'applications'));
  const handlers: FileHandler[] = [];
  for (const id of ids) {
    for (const dir of dirs) {
      const file = join(dir, id);
      const entry = await readFile(file, 'utf8').catch(() => null);
      if (entry === null) continue;
      const label = desktopEntryName(entry);
      if (label) handlers.push({ id: file, label });
      break;
    }
  }
  return handlers;
}

const xdgDataDirs = () => [process.env.XDG_DATA_HOME || join(homedir(), '.local/share'),
  ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean);

/** A suffix's type as shared-mime-info names it (mime/globs2, `weight:type:*.ext` lines, heaviest first). */
async function linuxTypeOf(ext: string): Promise<string | null> {
  for (const dir of xdgDataDirs()) {
    const globs = await readFile(join(dir, 'mime/globs2'), 'utf8').catch(() => '');
    const line = globs.split('\n').find((row) => row.split(':')[2]?.toLowerCase() === '*' + ext);
    if (line) return line.split(':')[1]!;
  }
  return null;
}

/** A .desktop file's unlocalized Name, unless the entry is hidden. */
function desktopEntryName(entry: string): string | null {
  const body = entry.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] ?? '';
  if (/^Hidden\s*=\s*true\s*$/m.test(body)) return null;
  return body.match(/^Name\s*=\s*(.+)$/m)?.[1]?.trim() ?? null;
}
