import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';
import { windowsSystemProgram } from '@gugu/core/local/childProcess';
import { execFileCommand, execFileOutput, spawnDetachedCommand } from './utils';

/**
 * @@@file-handlers - 「用…打开」一个文件:列的是这台电脑上**能打开这种文件**的程序,由系统自己说(owner 12-06 起,
 * yangchichi 报 Word 文件推荐了 Cursor)。❌ 手写扩展名 → 程序的表;❌ 拿项目/文件夹那张 IDE 清单(openInApps.ts)来开文件。
 * - macOS:LaunchServices(NSWorkspace URLForApplicationToOpenURL + URLsForApplicationsToOpenURL),id = .app 的路径;
 * - Windows:Shell 的 SHAssocEnumHandlers(推荐的那些),id = 程序 exe 的路径(商店 App 没有 exe 路径,不列);
 * - Linux:xdg-mime 查类型和默认程序,各 applications 目录的 mimeinfo.cache 列其余的,id = .desktop 文件路径。
 * 默认程序排第一。打开时 id 必须是这一刻系统对这个文件说的那些之一:渲染层不能借它起任意程序。
 */
export interface FileHandler {
  /** Where the program is: a macOS .app, a Windows exe, a Linux .desktop file. */
  id: string;
  label: string;
}

/** A menu, not a catalog: the default and the next few the system ranks highest. */
const MAX_HANDLERS = 8;
const FRESH_MS = 5 * 60 * 1_000;
const cache = new Map<string, { at: number; handlers: Promise<FileHandler[]> }>();

export function fileHandlers(path: string, platform: NodeJS.Platform = process.platform): Promise<FileHandler[]> {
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

export async function openFileWith(args: { path: string; handler: string }, platform: NodeJS.Platform = process.platform): Promise<void> {
  const offered = await fileHandlers(args.path, platform);
  if (!offered.some((handler) => handler.id === args.handler)) throw new Error('This program is not one the system offers for this file');
  if (platform === 'darwin') return execFileCommand('open', ['-a', args.handler, args.path]);
  if (platform === 'win32') return spawnDetachedCommand(args.handler, [args.path]);
  return execFileCommand('gio', ['launch', args.handler, args.path]);
}

function readHandlers(path: string, platform: NodeJS.Platform): Promise<FileHandler[]> {
  if (platform === 'darwin') return macHandlers(path);
  if (platform === 'win32') return windowsHandlers(path);
  if (platform === 'linux') return linuxHandlers(path);
  return Promise.resolve([]);
}

function dedupe(list: FileHandler[]): FileHandler[] {
  const seen = new Set<string>();
  return list.filter((handler) => !seen.has(handler.id) && seen.add(handler.id));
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

// SHAssocEnumHandlers lists the default first. GetName is the program's exe for a desktop program; a Store App's is not a path.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class GuguAssoc {
  [ComImport, Guid("F04061AC-1659-4a3f-A954-775AA57FC083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAssocHandler {
    [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumAssocHandlers {
    [PreserveSig] int Next(uint count, [Out, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.Interface, SizeParamIndex = 0)] IAssocHandler[] items, out uint fetched);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHAssocEnumHandlers(string extension, int filter, out IEnumAssocHandlers handlers);
  public static string[] List(string extension) {
    var found = new List<string>();
    IEnumAssocHandlers handlers;
    if (SHAssocEnumHandlers(extension, 1, out handlers) != 0 || handlers == null) return found.ToArray();
    var one = new IAssocHandler[1]; uint fetched;
    while (handlers.Next(1, one, out fetched) == 0 && fetched == 1) {
      string name, label;
      if (one[0].GetName(out name) == 0 && one[0].GetUIName(out label) == 0) found.Add(name + "\\t" + label);
    }
    return found.ToArray();
  }
}
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[GuguAssoc]::List($env:GUGU_OPEN_WITH_EXTENSION) | ForEach-Object { $_ }
`;

async function windowsHandlers(path: string): Promise<FileHandler[]> {
  const extension = extname(path);
  if (!extension) return [];
  const output = await execFileOutput(windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], {
    timeout: 20_000,
    env: { GUGU_OPEN_WITH_EXTENSION: extension },
  });
  return output.split(/\r?\n/).flatMap((line) => {
    const [id, label] = line.split('\t');
    return id && label && /^[a-z]:\\.+\.exe$/i.test(id.trim()) ? [{ id: id.trim(), label: label.trim() }] : [];
  });
}

async function linuxHandlers(path: string): Promise<FileHandler[]> {
  const mime = (await execFileOutput('xdg-mime', ['query', 'filetype', path], { timeout: 10_000 })).trim();
  if (!mime) return [];
  const fallback = (await execFileOutput('xdg-mime', ['query', 'default', mime], { timeout: 10_000 }).catch(() => '')).trim();
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local/share');
  const dirs = [dataHome, ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean).map((dir) => join(dir, 'applications'));
  const ids = [...(fallback ? [fallback] : [])];
  for (const dir of dirs) {
    const cached = await readFile(join(dir, 'mimeinfo.cache'), 'utf8').catch(() => '');
    const line = cached.split('\n').find((row) => row.startsWith(`${mime}=`));
    if (line) ids.push(...line.slice(mime.length + 1).split(';').filter(Boolean));
  }
  const handlers: FileHandler[] = [];
  for (const id of new Set(ids)) {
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
