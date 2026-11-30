import type { ChildProcess, ChildProcessWithoutNullStreams, SpawnOptions } from 'node:child_process';
// 相对 `.ts` 路径同下:这份源码会被 node 直接跑。
import { execFile, spawn, windowsSystemProgram } from '../../../core/src/local/childProcess.ts';
import type { Readable } from 'node:stream';
// `.ts` 全路径:codex ACP 桥(runtime/codex-app-server-acp.mjs)在单测里由 node 直接跑这份源码。
import { planDirectSpawn } from './windows-launcher.ts';

/**
 * 一个被拥有的子进程:spawn 时拿到它,停的时候停的是它**整棵树**。平台差异只在这里。
 *
 * - POSIX:`detached: true` 让子进程自成一组,信号发给 `-pid`(整组);组已不在就退回只发给它本身。
 *   不 detached 的子进程与宿主同组,只能发给它本身。
 * - Windows:`detached` 一律不传给 spawn。那里它不是进程组,而是 `DETACHED_PROCESS`:子进程没有控制台,
 *   CREATE_NO_WINDOW 被系统忽略 ⇒ 它再起的每个控制台孙进程(git、reg、where…)各弹一个新黑框;包了
 *   cmd.exe / powershell.exe 时连输出都接不到管道上(2026-09-16 win-dev 实测 `codex.cmd --version`:
 *   detached:true 时 exit 0、stdout 空)。不 detached ⇒ 子进程拿到一个隐藏的控制台,孙进程继承它。
 *   没有进程组,`child.kill()` 只结束 `child.pid` 这一个进程。停止 = 在**活根**上异步
 *   `taskkill /T /F`,它沿父子链走完整棵树。根已退出时不再按它的 pid 发任何东西(pid 可能已被复用)。
 *   taskkill 一律异步起:同步 spawn 会挂住调用它的线程,而调用方包括 Electron 主进程的退出停机。
 *
 * 命令先经 `planDirectSpawn`:单可执行文件的 npm `.cmd` 壳直接换成那个 exe,换不出来的才包 cmd.exe ——
 * 包了壳时根是 cmd.exe,它要等自己的孩子退出才退出,所以「根活着」覆盖了真程序活着的全部时间。
 */
export interface OwnedChild<C extends ChildProcess = ChildProcess> {
  readonly child: C;
  /** 同步触发整树停止。Windows 上 taskkill 在根仍存活时失败,交给 `onError`。 */
  kill(signal?: NodeJS.Signals): void;
  /**
   * 停整树并等到它停下:POSIX 先 SIGTERM,`graceMs` 内没停就 SIGKILL;Windows 活根上 taskkill /T /F,
   * 再等整棵树的进程句柄都 signaled(`WINDOWS_TREE_EXIT_MS`,不看 graceMs/killMs)。到期没停下 ⇒ reject。
   * 同一个 handle 只停一次。
   */
  stop(options?: { graceMs?: number; killMs?: number }): Promise<void>;
}

export type OwnedChildOptions = SpawnOptions & {
  /**
   * 这个子进程的错误出口:它的 'error' 事件(spawn 失败、Node 杀不动它)和 `kill()` 停不下来的树。
   * spawn 当场挂上 —— 没有监听者的 'error' 会被 Node 抛成未捕获异常,带走整个宿主。
   */
  onError: (error: Error) => void;
  platform?: NodeJS.Platform;
};

const POLL_MS = 50;

/**
 * @@@wdfilter-rundown — on Windows a killed process is not gone when its exit code is set: its last thread still has
 * to close every handle it held, and closing a file it wrote waits for Defender (WdFilter scan-on-close, answered by
 * MsMpEng). Kernel stack of such a thread: PspExitThread -> ObKillProcess -> IopCloseFile -> WdFilter!MpPreCleanup ->
 * MpScanFile -> FltSendMessage; it took 8-50 s on a test VM. Meanwhile `process.kill(pid, 0)` already says the process
 * is gone while its files are still in use, which is how the next install attempt hit "in use" (gugu-dev#1838). So a
 * tree stop opens every member's handle before the kill and waits until all of them are signalled, against this one
 * budget. The installer's app check waits for the same thing (patches/app-builder-lib, WAIT_APP_EXE_RELEASED).
 */
export const WINDOWS_TREE_EXIT_MS = 60_000;

export function spawnOwnedChild(
  command: string,
  args: readonly string[],
  options: OwnedChildOptions & { stdio?: 'pipe' }
): OwnedChild<ChildProcessWithoutNullStreams>;
export function spawnOwnedChild(
  command: string,
  args: readonly string[],
  options: OwnedChildOptions & { stdio: ['ignore' | 'pipe', 'pipe', 'pipe'] }
): OwnedChild<ChildProcess & { stdout: Readable; stderr: Readable }>;
export function spawnOwnedChild(command: string, args: readonly string[], options: OwnedChildOptions): OwnedChild;
export function spawnOwnedChild(
  command: string,
  args: readonly string[],
  { onError, platform = process.platform, ...spawnOptions }: OwnedChildOptions
): OwnedChild {
  const launch = planDirectSpawn(command, args, { env: spawnOptions.env, platform });
  const windows = platform === 'win32';
  const group = !windows && spawnOptions.detached === true;
  const child = spawn(launch.command, launch.args, {
    ...spawnOptions,
    ...(launch.env ? { env: launch.env } : {}),
    ...launch.spawnOverrides,
    detached: group,
  });
  child.on('error', onError);
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
  const hasExited = (): boolean => child.exitCode != null || child.signalCode != null;
  /** 根已退出,且(成组时)组里也没人了 —— 此后这个 pid / pgid 可能被复用,不再对它发任何信号。 */
  const isSettled = (): boolean => hasExited() && !(group && processAlive(-child.pid!));

  const signal = (sig: NodeJS.Signals): void => {
    if (child.pid === undefined || isSettled()) return;
    if (group) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        // 组已经没了(或只剩组长):退回只发给它本身。
      }
    }
    child.kill(sig);
  };

  /** 一个 handle 只起一次 taskkill:`kill()` 与随后的 `stop()` 等的是同一次。 */
  let treeKill: Promise<void> | undefined;
  const killTree = (): Promise<void> => {
    const pid = child.pid;
    if (pid === undefined || hasExited()) return Promise.resolve();
    treeKill ??= stopWindowsTree(pid, WINDOWS_TREE_EXIT_MS);
    return treeKill;
  };

  const settled = async (ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (!isSettled()) {
      if (Date.now() >= deadline) return false;
      // 根的 exit 是事件;根退了之后组里剩下的成员只能轮询。
      await (hasExited() ? sleep(POLL_MS) : Promise.race([exited, sleep(POLL_MS)]));
    }
    return true;
  };

  let stopping: Promise<void> | undefined;
  const stop = async ({ graceMs = 2_000, killMs = 2_000 } = {}): Promise<void> => {
    if (child.pid === undefined) return;
    if (windows) {
      // stopWindowsTree resolved only after the root's handle was signalled; Node's 'exit' follows it.
      await killTree();
      if (!(await settled(WINDOWS_TREE_EXIT_MS))) {
        throw new Error(`process tree ${child.pid} still running ${WINDOWS_TREE_EXIT_MS}ms after taskkill`);
      }
      return;
    }
    signal('SIGTERM');
    if (await settled(graceMs)) return;
    signal('SIGKILL');
    if (await settled(killMs)) return;
    throw new Error(`${group ? 'process group' : 'process'} ${child.pid} still running after SIGTERM and SIGKILL`);
  };

  return {
    child,
    kill(sig = 'SIGTERM') {
      if (!windows) {
        signal(sig);
        return;
      }
      killTree().catch((error: unknown) => onError(error as Error));
    },
    stop(stopOptions) {
      stopping ??= stop(stopOptions);
      return stopping;
    },
  };
}

/**
 * One PowerShell step, so the tree is pinned before anything dies: list the root's descendants (parent link plus
 * creation order, so a reused pid is not mistaken for a child), open a handle on every member, run taskkill /T /F, then
 * wait on those handles (@@@wdfilter-rundown). Resolves when all of them are signalled; rejects naming the ones still
 * running at the deadline and what taskkill said.
 */
function stopWindowsTree(pid: number, budgetMs: number): Promise<void> {
  const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
  const encoded = Buffer.from(windowsTreeStopScript(pid, budgetMs), 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: budgetMs + 30_000, windowsHide: true }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`stopping process tree ${pid} failed: ${taskkillFailure(error, stdout, stderr)}`));
          return;
        }
        let result: WindowsTreeStop;
        try {
          result = parseWindowsTreeStop(String(stdout));
        } catch (parseError) {
          reject(new Error(`stopping process tree ${pid} returned no result: ${(parseError as Error).message}`));
          return;
        }
        if (result.stillRunning.length === 0) resolve();
        else reject(new Error(`process tree ${pid} still running ${budgetMs}ms after taskkill: ` +
          `${result.stillRunning.join(', ')} of ${result.tree.join(', ')}; taskkill exit ${result.taskkillExit}: ${result.taskkill || 'printed nothing'}`));
      });
  });
}

export function windowsTreeStopScript(pid: number, budgetMs: number): string {
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(budgetMs) || budgetMs < 0) throw new Error(`invalid tree stop ${pid} ${budgetMs}`);
  return [
    "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8",
    `$root = ${pid}; $budget = ${budgetMs}`,
    '$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)',
    '$byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }',
    '$tree = New-Object System.Collections.Generic.List[int]; $tree.Add($root)',
    'for ($i = 0; $i -lt $tree.Count; $i++) { $parent = $byId[$tree[$i]]',
    '  foreach ($p in $all) { $id = [int]$p.ProcessId',
    '    if ([int]$p.ParentProcessId -eq $tree[$i] -and -not $tree.Contains($id) -and (-not $parent -or $p.CreationDate -ge $parent.CreationDate)) { $tree.Add($id) } } }',
    '$held = @(foreach ($id in $tree) { try { $h = [Diagnostics.Process]::GetProcessById($id); $null = $h.Handle; $h } catch {} })',
    // taskkill reports members that already exited on stderr; that must not end the script before the wait.
    "$ErrorActionPreference = 'Continue'",
    '$out = & "$env:SystemRoot\\System32\\taskkill.exe" /PID $root /T /F 2>&1; $code = $LASTEXITCODE',
    '$deadline = [DateTime]::UtcNow.AddMilliseconds($budget)',
    '$left = @(foreach ($h in $held) { $ms = [int][Math]::Max(0, ($deadline - [DateTime]::UtcNow).TotalMilliseconds); if (-not $h.WaitForExit($ms)) { $h.Id } })',
    "[pscustomobject]@{ tree = @($tree.ToArray()); taskkillExit = $code; taskkill = (@($out | ForEach-Object { \"$_\".Trim() } | Where-Object { $_ }) -join ' | '); stillRunning = $left } | ConvertTo-Json -Compress",
  ].join('\n');
}

export interface WindowsTreeStop { tree: number[]; taskkillExit: number; taskkill: string; stillRunning: number[] }

/** ConvertTo-Json collapses a one-element array to a scalar, so both shapes are accepted. */
export function parseWindowsTreeStop(stdout: string): WindowsTreeStop {
  const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
  if (!line) throw new Error('empty output');
  const raw = JSON.parse(line) as Record<string, unknown>;
  const ids = (value: unknown): number[] => (value == null ? [] : Array.isArray(value) ? value : [value]).map((id) => {
    if (!Number.isInteger(id)) throw new Error(`not a pid: ${JSON.stringify(id)}`);
    return id as number;
  });
  return { tree: ids(raw.tree), taskkillExit: Number(raw.taskkillExit), taskkill: String(raw.taskkill ?? ''), stillRunning: ids(raw.stillRunning) };
}

/**
 * Why taskkill failed, in its own words: its exit code (or that our timeout killed it) and what it printed.
 * `execFile`'s message alone ("Command failed: …") reads the same for a refusal and for a timeout.
 */
export function taskkillFailure(
  error: { code?: unknown; killed?: boolean; signal?: unknown; status?: unknown },
  stdout: unknown,
  stderr: unknown,
): string {
  const exit = error.killed ? `timed out and was killed (${String(error.signal)})` : `exit ${String(error.code ?? error.status)}`;
  const printed = [String(stdout ?? '').trim(), String(stderr ?? '').trim()].filter(Boolean).join(' | ');
  return `${exit}; ${printed || 'printed nothing'}`;
}

/** 信号 0 只问存在与否(负 pid = 整组);EPERM = 存在但不归我们发信号。 */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
