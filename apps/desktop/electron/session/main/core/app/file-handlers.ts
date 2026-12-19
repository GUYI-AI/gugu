import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join } from 'node:path';
import { shell } from 'electron';
import { windowsSystemProgram } from '@gugu/core/local/childProcess';
import { hostCopy } from '../../../../foundation/host-locale-store';
import { log } from '@main/lib/logger';
import { execFileCommand, execFileOutput } from './utils';

/**
 * @@@file-handlers - 「用…打开」一个文件:列的是这台电脑上**能打开这种文件**的程序,由系统自己说(owner 12-06 起,
 * yangchichi 报 Word 文件推荐了 Cursor)。❌ 手写扩展名 → 程序的表;❌ 拿项目/文件夹那张 IDE 清单(openInApps.ts)来开文件。
 * - macOS:LaunchServices(NSWorkspace URLForApplicationToOpenURL + URLsForApplicationsToOpenURL),id = .app 的路径;
 * - Windows:Shell 的 SHAssocEnumHandlers(推荐的那些),id = 它的 GetName,打开走它自己的 Invoke(商店 App 也能开);
 * - Linux:GIO(gio info 查类型,gio mime 列默认程序和登记了这个类型的程序),id = .desktop 文件路径,用 gio launch 打开。
 * 默认程序排第一。打开时 id 必须是这一刻系统对这个文件说的那些之一:渲染层不能借它起任意程序。
 *
 * @@@file-openers - 每一处「打开方式 ›」都是这一张表(`fileOpeners`)和这一个动作(`handOff`):系统为这种文件给的程序,
 * 最后是文件管理器(`finder`,在其中显示;它的名字是宿主语言的「在访达中显示」,各处原样显示)。路径是这台电脑上的:工作副本的文件、消息里的本机路径,或者群文件 / 附件在
 * `<下载>/咕咕/<群>/` 里那份人自己的副本(desktopFileAccess `openWith`)。❌ 文件缓存、file-store:那里的字节按 sha
 * 共享、不再校验,交给外部程序就会被改坏。
 */
interface FileHandler {
  /** Where the program is: a macOS .app, a Windows exe, a Linux .desktop file. */
  id: string;
  label: string;
}

/**
 * A menu, not a catalog: the default and the next few the system ranks highest. Seven keep the longest 「打开方式 ›」 (the
 * Files App's: new tab, beside, these, the file manager) at ten rows, under a search field and a scroll (@@@menu-long-list).
 */
export const MAX_HANDLERS = 7;
const FRESH_MS = 5 * 60 * 1_000;
const cache = new Map<string, { at: number; handlers: Promise<FileHandler[]> }>();

function fileHandlers(path: string, platform: NodeJS.Platform = process.platform): Promise<FileHandler[]> {
  if (!isAbsolute(path)) return Promise.reject(new Error('A file is named by its absolute path'));
  // The system answers by the file's type, which its extension names; a file without one is asked each time.
  const ext = extname(path).toLowerCase();
  const key = `${platform}:${ext}`;
  const kept = ext ? cache.get(key) : undefined;
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.handlers;
  const handlers = readHandlers(path, platform).then((list) => dedupe(list).slice(0, MAX_HANDLERS));
  if (ext) {
    cache.set(key, { at: Date.now(), handlers });
    handlers.catch(() => cache.delete(key));
  }
  return handlers;
}

/** The file manager's row: it shows the file in its folder. */
export const FILE_MANAGER = 'finder';
/** No row: what a click hands a file no page draws to (the system's default program). */
export const DEFAULT_PROGRAM = 'default';

/**
 * The rows of 「打开方式 ›」 for a file of this computer, or (`name`) for a chat file before its copy exists: the system
 * answers by the type its name says, asked of an empty file of that name. A failed lookup leaves the file manager row (main's log has it).
 */
export async function fileOpeners(file: { path: string } | { name: string }, platform: NodeJS.Platform = process.platform): Promise<FileHandler[]> {
  const names = hostCopy().showInFileManager;
  const manager = { id: FILE_MANAGER, label: platform === 'darwin' || platform === 'win32' ? names[platform] : names.other };
  const path = 'path' in file ? file.path : await probeOf(file.name);
  const programs = await fileHandlers(path, platform).catch((error: unknown) => {
    log.warn('[file-openers] the system could not list programs for a file', { error: error instanceof Error ? error.message : String(error) });
    return [];
  });
  return [...programs, manager];
}

// The system's answer depends on the type alone: one empty file per suffix, never the person's bytes.
async function probeOf(name: string): Promise<string> {
  const dir = join(tmpdir(), 'gugu-file-openers');
  const path = join(dir, `probe${extname(basename(name)).toLowerCase()}`);
  await mkdir(dir, { recursive: true });
  if (!(await stat(path).catch(() => null))) await writeFile(path, '');
  return path;
}

/** The path a request names is not on this computer: the renderer says so in its own words. */
export class PathNotOnThisComputer extends Error {
  constructor(readonly path: string) {
    super(`Not on this computer: ${path}`);
  }
}

/** A folder that runs when opened: a macOS app or other bundle (`Contents/Info.plist`), whatever it is named. */
async function isRunnableBundle(realDirectory: string): Promise<boolean> {
  if (extname(realDirectory).toLowerCase() === '.app') return true;
  return stat(join(realDirectory, 'Contents', 'Info.plist')).then(() => true, () => false);
}

/**
 * One file of this computer to the program picked: a `fileOpeners` row, or `DEFAULT_PROGRAM`. The file manager opens a
 * folder and selects anything else — a program too (a macOS .app is a folder that runs, also through a link: openPath would
 * run it). A path that is not here is said so (PathNotOnThisComputer), ❌ handed on to fail without a word.
 */
export async function handOff(path: string, opener: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!isAbsolute(path)) throw new Error('Path must be absolute');
  const real = await realpath(path).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT' || error.code === 'ENOTDIR' ? new PathNotOnThisComputer(path) : error;
  });
  const folder = (await stat(real)).isDirectory() && !(await isRunnableBundle(real));
  if (opener === DEFAULT_PROGRAM || (folder && opener === FILE_MANAGER)) {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
    return;
  }
  if (opener === FILE_MANAGER) return void shell.showItemInFolder(path);
  return openFileWith({ path, handler: opener }, platform);
}

async function openFileWith(args: { path: string; handler: string }, platform: NodeJS.Platform = process.platform): Promise<void> {
  const offered = await fileHandlers(args.path, platform);
  if (!offered.some((handler) => handler.id === args.handler)) throw new Error('This program is not one the system offers for this file');
  if (platform === 'darwin') return execFileCommand('open', ['-a', args.handler, args.path]);
  if (platform === 'win32') return windowsScript({ GUGU_OPEN_WITH_PATH: args.path, GUGU_OPEN_WITH_EXTENSION: extname(args.path), GUGU_OPEN_WITH_HANDLER: args.handler }).then(() => undefined);
  return execFileCommand('gio', ['launch', args.handler, args.path]);
}

function readHandlers(path: string, platform: NodeJS.Platform): Promise<FileHandler[]> {
  if (platform === 'darwin') return macHandlers(path);
  if (platform === 'win32') return windowsHandlers(path);
  if (platform === 'linux') return linuxHandlers(path);
  return Promise.resolve([]);
}

/** One row per name: copies of one program (a browser kept by each test run) are one choice, the system's first. */
function dedupe(list: FileHandler[]): FileHandler[] {
  const seen = new Set<string>();
  return list.filter((handler) => !seen.has(handler.label) && seen.add(handler.label));
}

const MAC_SCRIPT = `
ObjC.import('AppKit')
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0])
  const workspace = $.NSWorkspace.sharedWorkspace
  const files = $.NSFileManager.defaultManager
  const out = []
  const add = (app) => {
    if (!app || app.isNil()) return
    const path = ObjC.unwrap(app.path)
    out.push({ id: path, label: ObjC.unwrap(files.displayNameAtPath(path)).replace(/\\.app$/, '') })
  }
  add(workspace.URLForApplicationToOpenURL(url))
  const all = workspace.URLsForApplicationsToOpenURL(url)
  for (let i = 0; i < all.count; i++) add(all.objectAtIndex(i))
  return JSON.stringify(out)
}
`;

async function macHandlers(path: string): Promise<FileHandler[]> {
  const output = await execFileOutput('osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT, path], { timeout: 10_000 });
  return JSON.parse(output) as FileHandler[];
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
async function linuxHandlers(path: string): Promise<FileHandler[]> {
  const env = { LC_ALL: 'C' };
  const info = await execFileOutput('gio', ['info', '-a', 'standard::content-type', path], { timeout: 10_000, env });
  const mime = info.match(/standard::content-type:\s*(\S+)/)?.[1];
  if (!mime) return [];
  const listed = await execFileOutput('gio', ['mime', mime], { timeout: 10_000, env });
  const ids = new Set([...listed.matchAll(/(\S+\.desktop)\s*$/gm)].map((match) => match[1]!));
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local/share');
  const dirs = [dataHome, ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean).map((dir) => join(dir, 'applications'));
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

/** A .desktop file's unlocalized Name, unless the entry is hidden. */
function desktopEntryName(entry: string): string | null {
  const body = entry.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] ?? '';
  if (/^Hidden\s*=\s*true\s*$/m.test(body)) return null;
  return body.match(/^Name\s*=\s*(.+)$/m)?.[1]?.trim() ?? null;
}
