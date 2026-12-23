import type { IExecutionContext } from '../../exec/execution-context';
import { PathLookupIncompleteError } from '../../exec/path-lookup-error';
import type { Platform, WindowsRegisteredPath } from '../capability';
import { toPlatform } from './install-options';
import type { DependencyStatus, ProbeResult } from './types';

/**
 * 版本号长什么样。判「它报出版本了吗」和抽取版本号用的是同一把尺。
 *
 * ⚠️ 每一段都必须以数字收尾。原来写的是 `[\d.]*`,它会把**句末的那个点**一起吃进来 ——
 * GitHub Copilot 的 `--version` 打印 `1.0.87.`,面板于是写着「已安装 v1.0.87.」。
 * 2026-09-22 真机撞到。`.test` 那一路不受影响:带句点的版本串照样含有一个合法版本子串。
 */
export const VERSION_RE = /(\d+\.\d+(?:\.\d+)*)/;

/**
 * 读版本的那段文字 —— 启动闸、资源库、能不能跑、会话诊断、Claude 桥配对都只经这一处。
 * 声明了自己那一行(`HostDependencyDescriptor.versionLine`)的家只认那一行:恰好一行匹配才算;没有一行匹配、
 * 或不止一行匹配(包装器自己也打一行同样的标识)就是 null(没读到版本),❌ 退回第一行或整段里的第一个数字 ——
 * 包装器自己的版本号(reclaude 打的 `v1.7.4`)曾被这样读成 claude 的版本,启动闸判「太旧」。
 * 没声明的家整段照旧。
 */
export function versionTextOf(output: string, versionLine: RegExp | undefined): string | null {
  if (!versionLine) return output;
  const lines = output.split('\n').map((line) => line.trim()).filter((line) => versionLine.test(line));
  return lines.length === 1 ? lines[0] : null;
}

/**
 * @@@wrapper-version-probe — 问这个可执行文件「它跑的 CLI 是哪一版」用哪组参数。探版本的三处(资源库
 * `runVersionProbe`、启动闸、Claude 桥)都经这一处,包装器的分支只在这里。
 *
 * reclaude(装成 `claude` 的账号路由客户端)把 `--version` 当成自己的命令,只打它自己的版本(`v1.7.4`);
 * 它把 `cli <参数>` 原样交给它跑的 Claude Code(`cli --version` → `2.1.322 (Claude Code)`,2026-11-20 实测)。
 * 按跟随软链接之后的文件名认,❌ 按用户敲的命令名认(它装成 `claude`)。
 */
export async function versionProbeArgs(executable: string, args: readonly string[], ctx: IExecutionContext): Promise<string[]> {
  const real = await resolveRealpath(executable, ctx);
  return /(?:^|[\\/])reclaude$/.test(real) ? ['cli', ...args] : [...args];
}

/**
 * 一次探测该读成什么状态。
 *
 * **这是唯一一份口径。** 曾经有两份:`resolveProbeStatus` 里一份、`descriptor-from-provider`
 * 里给每个 agent 兜底的 `agentResolveStatus` 里一份 —— 后者第一句就是「解析出路径就算可用」,
 * 而它才是 agent 实际走的那条。只改前一份的结果是:单测全绿、真机纹丝不动。#4271
 * ⇒ 那条可覆盖的口径(descriptor 上的 `resolveStatus` 与插件侧的 behavior 钩子)已整条删掉,
 *   全仓只剩这一个函数,❌ 别再开第二个入口。
 *
 * 判据:
 * - 文件在 ≠ 它能跑。升级 Node 之后 npm 的 shim 指着不存在的运行时、二进制架构不对、依赖库
 *   缺失、切安装渠道切到一半 —— 都是文件好端端在盘上、一跑就挂。
 * - 留了余地:非零退出**但仍然报出了版本号**的照旧算可用,有些 CLI 的 `--version` 本来就以
 *   非零退出。只有「跑挂了而且没报出版本」才判 error。
 */
export function defaultProbeStatus(result: ProbeResult, versionLine?: RegExp): DependencyStatus {
  if (result.signal && !result.timedOut) return 'error';
  const ranAndFailed = result.exitCode !== null && result.exitCode !== 0 && !result.timedOut;
  const printed = result.stdout || result.stderr;
  const own = versionTextOf(printed, versionLine);
  const reportedAVersion = own !== null && VERSION_RE.test(versionLine ? own : printed.split('\n')[0] ?? '');
  if (result.path !== null) return ranAndFailed && !reportedAVersion ? 'error' : 'available';
  if (result.timedOut && result.stdout) return 'available';
  if (result.exitCode !== null && (result.stdout || result.stderr)) return 'available';
  return result.exitCode === null ? 'missing' : 'error';
}

const WHICH_TIMEOUT_MS = 5_000;
const VERSION_PROBE_TIMEOUT_MS = 10_000;
const REALPATH_TIMEOUT_MS = 5_000;

function targetPlatform(platform?: Platform): Platform {
  return platform ?? toPlatform(process.platform);
}

function outputLines(stdout: string): string[] {
  return stdout
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * `where` may emit npm's extensionless POSIX shim before its Windows launcher.
 * Keep entries in PATH/PATHEXT order while dropping npm's extensionless POSIX
 * shim. Windows launchers such as cmd/ps1 remain available to platform-aware
 * callers.
 */
function windowsCommandPaths(stdout: string): string[] {
  return outputLines(stdout).filter((path) => /(?:^|[\\/])[^\\/]+\.[^\\/]+$/.test(path));
}

/**
 * `where` only takes a file name pattern, or `dir:pattern` to look in one directory. Handed a path
 * (`where C:\node\claude.cmd`) it exits 2 with `ERROR: Invalid pattern is specified in
 * "path:pattern"`, so every absolute path — a pinned copy, a saved path, a cached probe result —
 * read as "not found" on Windows. Split a path into the `dir:pattern` form `where` does accept.
 *
 * Split by hand rather than with `node:path`: this module also ships in the renderer bundle.
 */
function windowsWhereArgument(command: string): string {
  const separator = Math.max(command.lastIndexOf('\\'), command.lastIndexOf('/'));
  // A bare name searches PATH only: plain `where codex` looks in the current directory first.
  if (separator < 0) return `$PATH:${command}`;
  const head = command.slice(0, separator);
  // A file at a drive or filesystem root keeps its separator: `C:\:claude.exe`, not `C::claude.exe`.
  const directory = head === '' || /^[A-Za-z]:$/.test(head) ? command.slice(0, separator + 1) : head;
  return `${directory}:${command.slice(separator + 1)}`;
}

/**
 * Windows 上找命令:本机上下文在进程内按 PATH × PATHEXT 找(`findWindowsCommandPaths`);
 * 找不了的上下文(远端)才用 `where`。本机查找没查完(PATH 里的网络盘不回话)抛 `PathLookupIncompleteError`,
 * 原样往上抛:❌ 退回 `where`(它卡在同一个网络盘上),❌ 读成「没装」。`where` 的输出是控制台代码页(中文系统 GBK),按 UTF-8 解出来,
 * 非 ASCII 路径(中文用户名、`测试 目录`)全成乱码 —— 装上了也「未检测到」,会话卡在 spawn ENOENT。
 */
async function windowsCommandLookup(
  command: string,
  ctx: IExecutionContext,
  env?: Record<string, string>,
): Promise<string[]> {
  const found = await ctx.findWindowsCommandPaths?.(command, env);
  if (found) return found;
  const { stdout } = await ctx.exec('where', [windowsWhereArgument(command)], { timeout: WHICH_TIMEOUT_MS, env });
  return windowsCommandPaths(stdout);
}

/**
 * Resolves all usable absolute paths for a command binary: `windowsCommandLookup` on Windows
 * (filtering non-Windows shims) and `which -a` on macOS/Linux. Returns an empty array when the
 * command is not found; rejects with `PathLookupIncompleteError` when that is unknown.
 *
 * The first entry is the PATH winner (same result as resolveCommandPath).
 */
export async function resolveAllCommandPaths(
  command: string,
  ctx: IExecutionContext,
  platform?: Platform,
  env?: Record<string, string>,
): Promise<string[]> {
  const plat = targetPlatform(platform);
  try {
    if (plat === 'windows') return await windowsCommandLookup(command, ctx, env);
    const { stdout } = await ctx.exec('which', ['-a', command], { timeout: WHICH_TIMEOUT_MS, env });
    return outputLines(stdout);
  } catch (error) {
    if (error instanceof PathLookupIncompleteError) throw error;
    return [];
  }
}

/**
 * Resolve declared vendor locations in order, preserving the existing path expansion on the target host.
 * Windows installer entries are read by the execution context that owns the target registry.
 */
export async function resolveKnownPaths(
  paths: readonly (string | WindowsRegisteredPath)[],
  ctx: IExecutionContext,
  platform?: Platform,
  env?: Record<string, string>,
): Promise<string[]> {
  const plat = targetPlatform(platform);
  const found: string[] = [];
  for (const declared of paths) {
    if (typeof declared !== 'string') {
      if (plat === 'windows') {
        const registered = await ctx.findWindowsRegisteredPaths?.(declared.registryKey, declared.relativePath, env);
        if (registered) found.push(...registered);
      }
      continue;
    }
    // 本机 Windows:`%VAR%` 与查找都在进程内做 —— `cmd /c echo` 的回显同样是控制台代码页,中文用户名的
    // `%LOCALAPPDATA%` 展开回来就是乱码。
    const local = plat === 'windows' ? await ctx.findWindowsCommandPaths?.(declared, env) : null;
    if (local) {
      if (local[0]) found.push(local[0]);
      continue;
    }
    const expanded = await expandKnownPath(declared, ctx, plat);
    if (!expanded) continue;
    const resolved = await resolveCommandPath(expanded, ctx, plat, env);
    if (resolved) found.push(resolved);
  }
  if (plat !== 'windows') return found;
  const seen = new Set<string>();
  return found.filter((candidate) => {
    const key = candidate.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function expandKnownPath(path: string, ctx: IExecutionContext, plat: Platform): Promise<string | null> {
  try {
    if (plat === 'windows') {
      if (!/%[A-Za-z_][A-Za-z0-9_]*%/.test(path)) return path;
      const { stdout } = await ctx.exec('cmd', ['/d', '/c', 'echo', path], { timeout: WHICH_TIMEOUT_MS });
      const expanded = stdout.trim();
      // 未定义的变量 `cmd` 会原样回显 ⇒ 仍带 %…% 就是展开失败。
      return expanded && !/%[A-Za-z_][A-Za-z0-9_]*%/.test(expanded) ? expanded : null;
    }
    if (!path.startsWith('~/')) return path;
    const { stdout } = await ctx.exec('sh', ['-c', 'printf %s "$HOME"'], { timeout: WHICH_TIMEOUT_MS });
    const home = stdout.trim();
    return home ? `${home}${path.slice(1)}` : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the absolute path of a command binary: `windowsCommandLookup` on Windows, `which` on macOS/Linux.
 * Returns `null` if the command is not found or the resolution fails; rejects with
 * `PathLookupIncompleteError` when a Windows PATH lookup could not finish.
 */
export async function resolveCommandPath(
  command: string,
  ctx: IExecutionContext,
  platform?: Platform,
  env?: Record<string, string>,
): Promise<string | null> {
  const plat = targetPlatform(platform);
  try {
    if (plat === 'windows') return (await windowsCommandLookup(command, ctx, env))[0] ?? null;
    const { stdout } = await ctx.exec('which', [command], { timeout: WHICH_TIMEOUT_MS, env });
    return outputLines(stdout)[0] ?? null;
  } catch (error) {
    if (error instanceof PathLookupIncompleteError) throw error;
    return null;
  }
}

/**
 * macOS ships `/usr/bin/git` as an xcrun stub: it runs the selected developer directory's git, and when the developer
 * tools are not installed it fails and opens the system "install developer tools" prompt. Such a stub is no git at all.
 * Decided without running the stub: `xcode-select -p` names the developer directory (it can name one that has since been
 * deleted), and the directory must hold the tool itself.
 */
export const MAC_DEVELOPER_TOOL_STUBS: ReadonlySet<string> = new Set(['/usr/bin/git']);

export async function isMissingMacDeveloperTool(
  candidate: string,
  ctx: IExecutionContext,
  platform?: Platform,
  env?: Record<string, string>,
): Promise<boolean> {
  if (targetPlatform(platform) !== 'macos' || !MAC_DEVELOPER_TOOL_STUBS.has(candidate)) return false;
  try {
    const { stdout } = await ctx.exec('xcode-select', ['-p'], { timeout: WHICH_TIMEOUT_MS, env });
    const developerDir = stdout.trim();
    if (!developerDir) return true;
    await ctx.exec('test', ['-x', `${developerDir}${candidate}`], { timeout: WHICH_TIMEOUT_MS, env });
    return false;
  } catch {
    return true;
  }
}

/**
 * Whether `candidate` is the main executable of an Electron desktop app: `LICENSE.electron.txt`, which electron-builder
 * writes beside the executable, is there. A desktop app is never the CLI of the same name, and running it (`--version`,
 * `acp`) starts or raises its window instead of answering. Windows only, because only there does the app answer the
 * CLI's name: the OpenCode desktop app installs `OpenCode.exe` into `%LOCALAPPDATA%\Programs\ai.opencode.desktop`, and a
 * case-insensitive `opencode` lookup finds it once that directory is on PATH (its Linux executable is `ai.opencode`; on
 * macOS it stays inside the app bundle). Decided from the file layout, without running it.
 * ❌ `resources\app.asar` as the marker: inside Electron, which runs this, `fs` reads an `.asar` as a directory, never a file.
 */
export async function isDesktopAppExecutable(
  candidate: string,
  ctx: IExecutionContext,
  platform?: Platform,
  env?: Record<string, string>,
): Promise<boolean> {
  if (targetPlatform(platform) !== 'windows') return false;
  const separator = Math.max(candidate.lastIndexOf('\\'), candidate.lastIndexOf('/'));
  if (separator < 0) return false;
  return (await resolveCommandPath(`${candidate.slice(0, separator)}\\LICENSE.electron.txt`, ctx, 'windows', env)) !== null;
}

const NODE_SCRIPT_NAME = /\.[cm]?js$/i;

/**
 * Whether `candidate` is a Node script (`programKind: 'node-script'`): a `.js`/`.cjs`/`.mjs` file, itself or
 * behind its symlinks, or a file whose first line is a `node` shebang. Read on the target host. A file we
 * cannot read is not accepted.
 */
export async function isNodeScript(candidate: string, ctx: IExecutionContext, platform?: Platform): Promise<boolean> {
  if (NODE_SCRIPT_NAME.test(candidate)) return true;
  if (targetPlatform(platform) === 'windows') return false;
  const real = await resolveRealpath(candidate, ctx, platform);
  if (NODE_SCRIPT_NAME.test(real)) return true;
  try {
    const { stdout } = await ctx.exec('head', ['-c', '128', real], { timeout: WHICH_TIMEOUT_MS });
    return /^#![^\n]*\bnode\b/.test(stdout);
  } catch {
    return false;
  }
}

/**
 * Resolves the canonical realpath of a binary by following symlinks.
 * Runs `realpath` on Unix or falls back to the given path on failure/Windows.
 * Used to determine the true install location for method inference.
 */
export async function resolveRealpath(
  resolvedPath: string,
  ctx: IExecutionContext,
  platform?: Platform
): Promise<string> {
  if (targetPlatform(platform) === 'windows') return resolvedPath;
  try {
    // 本机的上下文在进程内解析(每次探版本都会走到这里,❌ 每次另起一个进程);远端的跑 `realpath`。
    if (ctx.realpath) return await ctx.realpath(resolvedPath);
    const { stdout } = await ctx.exec('realpath', [resolvedPath], {
      timeout: REALPATH_TIMEOUT_MS,
    });
    const real = stdout.trim();
    return real || resolvedPath;
  } catch {
    return resolvedPath;
  }
}

/**
 * 版本探测也是一次「跑它」:把 harness 声明的会话级开关(#6186 关自更新,`selfUpdate` 的 env)叠在探测环境上。
 * copilot 实测 `--version` 就会把新版下载进 `~/Library/Caches/copilot/pkg`。
 *
 * - 调用方给了完整环境 ⇒ 叠在它上面;
 * - 没给 ⇒ 子进程本来就继承本进程的环境,从同一份出发再叠;
 * - 执行上下文带不了单次 env(SSH 会响亮抛错)⇒ 原样返回,远端探测的开关是已知缺口。
 */
export function withProbeSwitches(
  ctx: Pick<IExecutionContext, 'supportsLocalSpawn'>,
  base: Record<string, string> | undefined,
  switches: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  if (!switches || Object.keys(switches).length === 0 || !ctx.supportsLocalSpawn) return base;
  const from = base ?? Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
  return { ...from, ...switches };
}

/**
 * Runs `command args` and collects stdout/stderr up to a timeout.
 * Never throws — all failures are captured in the returned `ProbeResult`.
 *
 * `env` 是这一份二进制**真正跑起来时**的那份环境(#5702)。不给它,量到的「装没装、什么版本」
 * 就是在另一个环境里量出来的 —— 而用户在 Agents 设置里填的环境变量恰恰能左右它跑不跑得起来。
 */
export async function runVersionProbe(
  command: string,
  resolvedPath: string | null,
  args: string[],
  ctx: IExecutionContext,
  opts: { timeoutMs?: number; env?: Record<string, string> } = {}
): Promise<ProbeResult> {
  const bin = resolvedPath ?? command;
  const probeArgs = await versionProbeArgs(bin, args, ctx);
  try {
    const { stdout, stderr, processGroupResidualCount } = await ctx.exec(bin, probeArgs, {
      timeout: opts.timeoutMs ?? VERSION_PROBE_TIMEOUT_MS,
      processGroup: true,
      env: opts.env,
    });
    return {
      command,
      path: resolvedPath,
      stdout,
      stderr,
      exitCode: 0,
      timedOut: false,
      processGroupResidualCount,
    };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      code?: number;
      signal?: string | null;
      killed?: boolean;
      timedOut?: boolean;
      processGroupResidualCount?: number;
    };
    return {
      command,
      path: resolvedPath,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
      exitCode: e.code ?? null,
      ...(e.signal ? { signal: e.signal } : {}),
      timedOut: !!(e.timedOut ?? e.killed),
      processGroupResidualCount: e.processGroupResidualCount,
    };
  }
}
