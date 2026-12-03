import { spawnOwnedChild, type OwnedChild } from '@gugu/session-core/exec';
import type { InstallProgressReport } from '@gugu/session-core/deps';

// eslint-disable-next-line no-control-regex -- Mise emits ANSI SGR sequences that begin with the escape character.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
/** 剩余时间上限,口径同 `install-progress-meter.ts` 的同名常量。 */
const MAX_PLAUSIBLE_ETA_SECONDS = 6 * 60 * 60;
const BYTE_UNITS: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };

/**
 * Pinned mise's captured-stderr protocol, measured on v2026.9.12. Never invent a denominator.
 *
 * 认三种工具行,因为一次托管安装最多牵三个东西:
 *  · `http:gugu-<id>@…`  平台归档那条后端;
 *  · `npm:<包>@…`        npm 那条后端(aube);
 *  · `node@<版本>`       npm 后端一起装的解释器 —— 第一次装时它就是那 50MB,
 *                        不认它的话进度条会在下 node 的整段时间里一动不动。
 *
 * 实测到的阶段词(2026-09-22,同一个版本):`downloading` / `extracting` / `installing`、
 * aube 的 `checking package` / `resolving` / `fetching`、装完 node 时的 `node -v` / `npm -v`。
 * `waiting for node@…` 刻意不报:那一行不是一个阶段,是「还没开始」。
 */
export function miseProgress(line: string, elapsedMs: number): InstallProgressReport | undefined {
  const text = line.replace(ANSI, '');
  if (!/^\s*(?:http:gugu-[A-Za-z0-9_-]+|npm:(?:@[^\s@/]+\/)?[^\s@]+|node)@/.test(text)) return undefined;
  if (/\bwaiting for\b/.test(text)) return undefined;
  const phase = /\bchecking package\b|\bresolving\b/.test(text) ? 'resolving'
    : /\bdownloading\b|\bfetching\b/.test(text) ? 'downloading'
    : /\bextracting\b|\binstalling\b|\bnode -v\b|\bnpm -v\b/.test(text) ? 'installing' : undefined;
  if (!phase) return undefined;
  const bytes = /(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\s+(B|KB|MB|GB|KiB|MiB|GiB)\b/.exec(text);
  const rate = /(\d+(?:\.\d+)?)\s+(B|KB|MB|GB|KiB|MiB|GiB)\/s\b/.exec(text);
  const bytesDone = bytes ? Number(bytes[1]) * BYTE_UNITS[bytes[3]!]! : undefined;
  const bytesTotal = bytes ? Number(bytes[2]) * BYTE_UNITS[bytes[3]!]! : undefined;
  const bytesPerSecond = rate ? Number(rate[1]) * BYTE_UNITS[rate[2]!]! : undefined;
  // 剩余时间:mise 自己不报,但同一行里分子、分母、速度都是它的一手计数,除出来就是事实 ——
  // ❌ 不是估算。实测(2026-09-23,antigravity-acp 316 MB 的 zip)那一行长这样:
  // `downloading  12.0s  29.0/316.0 MB · 2.6 MB/s`。三样缺一样就不报。
  const eta = bytesDone !== undefined && bytesTotal !== undefined && bytesPerSecond && bytesTotal > bytesDone
    ? Math.round((bytesTotal - bytesDone) / bytesPerSecond)
    : undefined;
  return {
    phase, elapsedMs,
    ...(bytes ? { bytesDone, bytesTotal } : {}),
    ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
    // 与 `install-progress-meter.ts` 同一条上限:算得出但不可信的剩余时间(起步那几秒)不报。
    ...(eta !== undefined && eta <= MAX_PLAUSIBLE_ETA_SECONDS ? { etaSeconds: eta } : {}),
  };
}

/**
 * mise's own account of a failure, read from its captured stderr.
 *
 * mise writes two kinds of lines to stderr: progress (`mise <bar> 0/1 · 6.0s`, `mise ✗ http:gugu-…`, indented tool
 * lines) and log records (`mise ERROR …`, `mise WARN …`, with unprefixed continuation lines such as a checksum's
 * Expected/Actual). On failure it ends with `display_friendly_err` (mise `src/main.rs`): one `mise ERROR` record per
 * link of the error chain, then two fixed records, `Version: …` and `Run with --verbose …`, which say nothing.
 *
 * `cause` is that chain joined the way anyhow prints `{:#}`; null when stderr does not end in the fixed tail.
 * `log` is every log record except the fixed tail; progress lines are dropped.
 */
export function miseFailure(stderr: string): { cause: string | null; log: string } {
  const records: Array<{ level: string; text: string }> = [];
  let open: { level: string; text: string } | undefined;
  let tailAt = -1;
  for (const raw of stderr.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    const record = /^mise (ERROR|WARN|INFO|DEBUG|TRACE) (.*)$/.exec(line);
    if (record) {
      const [, level, text] = record;
      if (level === 'ERROR' && /^(?:Version: |Run with --verbose)/.test(text!)) {
        if (text!.startsWith('Version: ')) tailAt = records.length;
        open = undefined;
        continue;
      }
      open = { level: level!, text: text! };
      records.push(open);
    } else if (/^mise |^\s+\S+@\S/.test(line)) {
      open = undefined;
    } else if (open && line) {
      open.text += '\n' + line;
    }
  }
  let chainStart = tailAt;
  while (chainStart > 0 && records[chainStart - 1]!.level === 'ERROR') chainStart -= 1;
  return {
    cause: chainStart < tailAt ? records.slice(chainStart, tailAt).map((r) => r.text).join(': ') : null,
    log: records.map((r) => `${r.level} ${r.text}`).join('\n'),
  };
}

/** A failed mise command: `message` is mise's cause (or its log when it gave none); `log` is what the user may expand. */
export class MiseCommandError extends Error {
  constructor(message: string, readonly log: string) {
    super(message);
    this.name = 'MiseCommandError';
  }
}

/** A mise tool line without its elapsed-seconds column (which ticks on its own): two equal values mean nothing moved. */
export function miseLineActivity(line: string): string {
  return line.replace(ANSI, '').replace(/\b\d+(?:\.\d+)?s\b/g, '');
}

/**
 * 正在跑的 mise(各自一个进程组,`detached`):实例被信号停掉时主进程直接退出,组不会跟着走 —— 由 main.ts 的原生腿回收
 * 同步收掉,❌ 留成孤儿(首启的 `mise install` 没有时限,还占着从主进程继承来的调试端口)。
 */
const running = new Set<OwnedChild>();
export function killAllMiseProcessesSync(): void {
  for (const owned of running) owned.kill('SIGKILL');
}

/**
 * Deadline for every mise command except `install` (which has its own idle watchdog). These commands work on local
 * files only, but the first launch of the bundled mise.exe (106 MB) on Windows waits for Defender to scan it: 13 s
 * and 32 s on a clean Windows 11 machine, with MsMpEng busy for 9 s and 24 s, against 0.1-0.2 s for every later
 * launch. A 15 s deadline failed that first launch in 2 of 3 first installs. This one leaves room for a slower machine.
 */
export const MISE_COMMAND_TIMEOUT_MS = 120_000;

/** Direct process execution; cancellation waits for the owned process tree to terminate. */
export function runMiseProcess(command: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onOutput?: (line: string) => void;
}): Promise<string> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const owned = spawnOwnedChild(command, args, {
      cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      onError: (error) => { options.signal?.removeEventListener('abort', abort); reject(error); },
    });
    const child = owned.child;
    running.add(owned);
    let stdout = '';
    let stderr = '';
    let pendingLine = '';
    let kill: Promise<void> | undefined;
    const abort = () => {
      if (!child.pid || kill) return;
      kill = owned.stop({ graceMs: 0 });
      void kill.catch(reject);
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
      pendingLine += chunk;
      const lines = pendingLine.split(/\r?\n/);
      pendingLine = lines.pop() ?? '';
      for (const line of lines) options.onOutput?.(line);
    });
    child.once('close', (code) => {
      running.delete(owned);
      options.signal?.removeEventListener('abort', abort);
      if (pendingLine) options.onOutput?.(pendingLine);
      void (async () => {
        if (kill) await kill;
        options.signal?.throwIfAborted();
        if (code !== 0) {
          const { cause, log } = miseFailure(stderr);
          const fallback = 'mise exited with code ' + code;
          throw new MiseCommandError(cause ?? (log || fallback), log || stderr.trim() || fallback);
        }
        return stdout.trim();
      })().then(resolve, reject);
    });
  });
}
