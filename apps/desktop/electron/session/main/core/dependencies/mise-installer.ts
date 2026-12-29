import { runProgram } from '../../../../foundation/run-program';
import { constants as fsConstants } from 'node:fs';
import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { app } from 'electron';
import { log } from '@main/lib/logger';
import { lockLocalFile } from '../../lib/proper-lockfile';
import { replaceManagedLauncher, withManagedLauncherPublication } from './managed-launcher-publication';
import { prepareSessionRegistry, SESSION_REGISTRY } from './managed-session-registry';
import { INSTALL_PHASES, type InstallProgressReport } from '@gugu/session-core/deps';
import { DOWNLOAD_STAGE, isDownloadStageFailure } from '@gugu/session-core/deps/runtime';
import type { InstallCommandContext, InstallCommandError, InstallCommandOutcome } from '@gugu/session-core/deps/runtime';
import { err, ok, type Result } from '@gugu/session-shared';
import { managedAgentBinDir, managedAgentNpmRoot, managedAgentPrefix, managedMiseBinDir } from './managed-agent-home';
import { resolveMiseDistribution, type MiseDistribution, type MiseTarget } from './mise-distribution';
import { MISE_COMMAND_TIMEOUT_MS, MiseCommandError, miseLineActivity, miseProgress, runMiseProcess } from '../../../../foundation/mise-process';
import { startInstallProgressMeter } from './install-progress-meter';
import { buildAgentEnv } from '@main/core/pty/pty-env';
import { installerEnvironment } from '../../../../foundation/egress/installer';
import { anySignal } from '@gugu/core/shared/anySignal';
import { sameRelease, selectInstallSources, type InstallSourceCandidate } from './install-source-race';
import { nodeArchiveUrl, nodeMirrorEnvironment, rankDownloadMirrors } from './download-mirrors';

const IDLE_MS = 60_000;
/** 装到一半时多久往日志里记一笔进度:卡住时日志里要看得出停在哪一步(#7199 那次 2.5 分钟一行都没有)。 */
const PROGRESS_LOG_EVERY_MS = 30_000;

export function miseEnvironment(root: string, config: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // Only OS/transport inputs cross the installer boundary. Account keys and user mise settings do not.
  const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR']);
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => allowed.has(key.toUpperCase())));
  return {
    ...env,
    MISE_DATA_DIR: path.join(root, 'data'), MISE_CACHE_DIR: path.join(root, 'cache'),
    MISE_CONFIG_DIR: path.join(root, 'config'), MISE_STATE_DIR: path.join(root, 'state'),
    MISE_SYSTEM_CONFIG_DIR: path.join(root, 'system'), MISE_GLOBAL_CONFIG_FILE: config,
    MISE_GLOBAL_CONFIG_ROOT: root, MISE_CEILING_PATHS: root, MISE_TRUSTED_CONFIG_PATHS: root,
    MISE_OVERRIDE_CONFIG_FILENAMES: 'gugu.mise.toml',
    MISE_YES: '1', MISE_COLOR: '0', MISE_EXPERIMENTAL: '1', MISE_JOBS: '1',
    // The bundled mise is pinned and replaced only with Gugu, so its own "newer mise available" check
    // (`mise --version` fetches mise.jdx.dev/VERSION, 30 s HTTP timeout) is never useful here
    // (settings.toml `disable_update_warning`, 2026.9.12).
    MISE_DISABLE_UPDATE_WARNING: '1',
  };
}

export function bundledMisePath(): string {
  const osName = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'mise-bundle')
    : path.join(app.getAppPath(), 'mise-bundle', osName + '-' + process.arch);
  return path.join(root, 'mise', 'bin', process.platform === 'win32' ? 'mise.exe' : 'mise');
}

function shellQuote(value: string): string { return "'" + value.replaceAll("'", "'\\''") + "'"; }

/**
 * 这一家在 mise 里叫什么 —— 界面上显示的那条命令与真去跑的那条必须是同一个名字。
 * 平台归档与 ACP 注册表两种形态都走 http backend,工具名同形(`http:gugu-<binary>`)。
 */
export function miseToolName(target: MiseTarget): string {
  return target.backend.kind === 'npm' ? 'npm:' + target.package : 'http:gugu-' + target.binary;
}

/**
 * 启动器里那一行发行标记:咕咕装的是哪个版本,**写下来**而不是跑出来。
 *
 * 给 ACP 注册表那一形态用(#6335):那些 ACP 服务没有我们确知的 `--version`,执行它就是起一个
 * 服务,所以 descriptor 带 `skipVersionProbe`,版本读这一行(`readManagedLauncherRelease`)。
 * 值 = 装之前就从注册表钉死的版本号,与 mise 版本目录同源。
 */
const RELEASE_MARKER = 'gugu-release: ';

/** 从咕咕写的启动器里读出发行标记;不是咕咕的启动器、或没有这一行,就是 null —— ❌ 不猜。 */
export function launcherRelease(script: string): string | null {
  const line = script.split(/\r?\n/).find((entry) => /^(?:#|rem) gugu-release: /i.test(entry));
  const version = line?.slice(line.indexOf(RELEASE_MARKER) + RELEASE_MARKER.length).trim();
  return version && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

/**
 * 读一份托管启动器的发行标记 —— 只认咕咕自己那个 bin 目录里的文件。
 * 给依赖管理器的 `readManagedVersion` 用:`skipVersionProbe` 的家靠它报「装的是哪个版本」。
 */
export async function readManagedLauncherRelease(file: string): Promise<string | null> {
  const resolved = path.resolve(file);
  if (path.dirname(resolved).toLowerCase() !== path.resolve(managedMiseBinDir()).toLowerCase()) return null;
  try { return launcherRelease(await readFile(resolved, 'utf8')); } catch { return null; }
}

/**
 * mise 把工具名折成目录名的规则:去掉 `@`,`:`、`/` 与 `_` 变 `-`。
 * 实测(2026-09-22,打包的 2026.9.12):`npm:@google/gemini-cli` → `npm-google-gemini-cli`,
 * `http:gugu-claude` → `http-gugu-claude`;(2026-09-23 同一份 mise)`http:gugu-agy_acp_server`
 * → `http-gugu-agy-acp-server` —— 下划线也折。量测进度要照着它找目录,❌ 别猜。
 */
export function miseToolSlug(tool: string): string {
  return tool.replaceAll('@', '').replaceAll(':', '-').replaceAll('/', '-').replaceAll('_', '-');
}

/**
 * 发布出去的启动器。`pathPrefix` 给 npm backend 用:装出来的 `node_modules/.bin/<名字>` 是一个
 * `#!/usr/bin/env node` 的壳,PATH 里没有 node 就直接 `exec: node: not found`(实测),
 * 所以启动器要把咕咕自己那份 node 的 bin 目录前置进去。
 */
export function managedLauncher(executable: string, pathPrefix?: string, release?: string, args: readonly string[] = [], installDirectory?: string): string {
  if (process.platform === 'win32') {
    const relative = path.relative(managedMiseBinDir(), executable);
    // `%~dp0` 相对:整个托管目录被搬走之后这条壳仍然指得对。
    const prefix = pathPrefix
      ? 'set "PATH=%~dp0' + path.relative(managedMiseBinDir(), pathPrefix) + ';%PATH%"\r\n'
      : '';
    const marker = release ? 'rem ' + RELEASE_MARKER + release + '\r\n' : '';
    const fixed = args.map((arg) => ' "' + arg + '"').join('');
    return '@echo off\r\n' + marker + prefix + '"%~dp0' + relative + '"' + fixed + ' %*\r\n';
  }
  // A real script (not a symlink) keeps installation identity stable across mise's version directories.
  // 可执行文件按绝对路径 exec:同目录的兄弟文件(antigravity 的 `localharness_external`)原地不动,
  // 程序按自己的位置找到它们 —— 启动器只指路,❌ 不搬文件。
  const marker = release ? '# ' + RELEASE_MARKER + release + '\n' : '';
  const prefix = pathPrefix ? 'PATH=' + shellQuote(pathPrefix) + ':"$PATH"\nexport PATH\n' : '';
  // @@@session-registry (managed-session-registry.ts): the pid written here is the agent's after exec. A failed write
  // (a directory published before registries existed) never blocks the agent from starting. `true`, not `:`: a failed
  // redirection on a special builtin exits a POSIX shell.
  const register = installDirectory
    ? '{ true > ' + shellQuote(path.join(installDirectory, SESSION_REGISTRY) + '/') + '"$$"; } 2>/dev/null\n' : '';
  const fixed = args.map((arg) => ' ' + shellQuote(arg)).join('');
  return '#!/bin/sh\n' + marker + prefix + register + 'exec ' + shellQuote(executable) + fixed + ' "$@"\n';
}

/**
 * npm backend 装出来的可执行文件在哪 —— **读出来的**,不是拼出来的。
 * aube 落在 `node_modules/.bin/`,外部包管理器落在 `bin/`(mise 的 `bin_paths_for_install_path`
 * 两个都找)。Windows 上那个壳带什么后缀由包管理器定,所以逐个试、都不在就响亮报错。
 */
async function resolveNpmExecutable(directory: string, binary: string): Promise<string> {
  const dirs = [path.join(directory, 'node_modules', '.bin'), path.join(directory, 'bin')];
  const suffixes = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, binary + suffix);
      try { await access(candidate); return candidate; } catch { /* 下一个候选 */ }
    }
  }
  throw new Error('Installed package has no "' + binary + '" executable under ' + dirs.join(' or '));
}

type MisePreparation = { root: string; launcherDir: string };
type MiseRequest = NonNullable<InstallCommandContext['mise']>;
type MiseOperationResult = Result<InstallCommandOutcome, InstallCommandError>;
type InventoryRow = { version: string; install_path: string; installed: boolean };

function installedVersion(rows: InventoryRow[], version: string | undefined): InventoryRow | undefined {
  return rows.find((entry) => entry.version === version && entry.installed);
}

function managedInstallDirectory(row: InventoryRow | undefined, root: string, missing: string, outside: string): string {
  if (!row) throw new Error(missing);
  const installs = path.join(root, 'data', 'installs') + path.sep;
  const directory = path.resolve(row.install_path);
  if (!directory.startsWith(installs)) throw new Error(outside);
  return directory;
}

function environmentWithNode(env: NodeJS.ProcessEnv, nodeBin: string | undefined): NodeJS.ProcessEnv {
  return nodeBin ? { ...env, PATH: nodeBin + path.delimiter + (env.PATH ?? '') } : env;
}

/**
 * The first version number the installed executable prints for `--version`. A `v` prefix is part of how some print
 * it: OpenCode 2.x prints `opencode v2.4.3`, and `\b` does not fall between `v` and `2`, so a bare `\b\d+` never
 * matched it and every 2.x install was rejected as the wrong release.
 */
export function printedVersion(stdout: string): string | undefined {
  return stdout.match(/(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)?.[1];
}

function assertInstalledVersion(stdout: string, expected: string): void {
  if (printedVersion(stdout) !== expected) {
    throw new Error('Installed executable version does not match the selected release');
  }
}

/** The source resolved a release other than the one this update is for. Thrown before anything is written. */
class OtherReleaseError extends Error {
  constructor(readonly registry: string | null, readonly served: string) {
    super('The source serves ' + served + ', not the release this update is for');
  }
}

function shouldRetryDownload(result: MiseOperationResult, signal: AbortSignal): boolean {
  return !(result.success || signal.aborted || !isDownloadStageFailure(result.error)
    || ('artifacts' in result.error && result.error.artifacts?.length));
}

class MiseInstallOperation {
  private readonly request: MiseRequest;
  private readonly target: MiseTarget;
  private readonly operation: MiseRequest['operation'];
  private readonly tool: string;
  private readonly root: string;
  readonly work: string;
  private readonly config: string;
  private readonly launcher: string;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private env: NodeJS.ProcessEnv;
  private readonly mise: string;
  private readonly started: number;
  private readonly abort: AbortController;
  private readonly operationSignal: AbortSignal;
  private attemptAbort: AbortController;
  private signal: AbortSignal;
  private readonly attemptedSources: Array<string | null> = [];
  releaseLock: (() => Promise<void>) | undefined;
  private meter: ReturnType<typeof startInstallProgressMeter> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private idle = false;
  private candidate: string | undefined;
  private candidateExisted = false;
  published = false;
  private previousConfig: string | undefined;
  /**
   * 正在**取包**那一段(#6157)。
   *
   * 从「向源问发行物」起,到 mise 那条 install 命令跑完为止 —— 源不通、超时、
   * sha512 校验不过都落在这一段里。失败带上这个标记,上层才分得出「换个源重试一次有意义」
   * 与「装完之后的失败,换源也一样」(判据 `isDownloadStageFailure`)。
   * ❌ 不靠在 `output` 里认字符串:那串字来自 mise / aube / node 三层,换个版本就漂。
   */
  private downloading = false;
  /**
   * 最后一次进度读数(#7199):失败、取消、卡住时带回去,说清**卡在哪一步** ——
   * 取清单(resolving)/ 下载(已下多少、共多少、多快)/ 解压安装(installing)/ 校验(verifying)。
   */
  private lastReport: InstallProgressReport | undefined;
  /** The meter's latest reading. Any change in it, up or down, is activity: mise deletes and moves files too. */
  private measuredBytes = 0;
  private measuredFiles = 0;
  private lastLoggedAt = 0;

  constructor(private readonly context: InstallCommandContext, private readonly preparation?: MisePreparation) {
    const request = context.mise;
    if (!request) throw new Error('Mise operation target is required');
    const { target, operation } = request;
    this.request = request;
    this.target = target;
    this.operation = operation;
    this.tool = miseToolName(target);
    this.root = preparation?.root ?? path.join(managedAgentPrefix(), 'mise');
    this.work = path.join(this.root, 'operations', target.binary);
    this.config = path.join(this.work, 'global.toml');
    this.launcher = path.join(preparation?.launcherDir ?? managedMiseBinDir(), target.binary + (process.platform === 'win32' ? '.cmd' : ''));
    // Start with OS inputs; each actual Gugu-owned install resolves its download source below.
    this.baseEnv = miseEnvironment(this.root, this.config, buildAgentEnv());
    this.env = this.baseEnv;
    this.mise = bundledMisePath();
    this.started = Date.now();
    this.abort = new AbortController();
    this.attemptAbort = new AbortController();
    this.operationSignal = anySignal([context.signal, this.abort.signal]);
    this.signal = anySignal([this.operationSignal, this.attemptAbort.signal]);
  }

  private progress(measured: InstallProgressReport): void {
    // Every reading after the first source was abandoned says so; the new attempt starts its numbers from zero.
    const report = this.attemptedSources.length > 1 ? { ...measured, sourceSwitched: true } : measured;
    const phaseChanged = report.phase !== this.lastReport?.phase;
    this.lastReport = report;
    if (phaseChanged || Date.now() - this.lastLoggedAt >= PROGRESS_LOG_EVERY_MS) {
      this.lastLoggedAt = Date.now();
      log.info('[mise-installer] 安装进度', { tool: this.tool, ...report });
    }
    this.context.onProgress?.(report);
  }

  /**
   * 失败那一刻的进度。mise 自己报了分子分母就照用它的(同一个文件的一手计数);
   * 没报总量时才用落点目录实测的字节数 —— 那个数把下载文件、解出来的副本、node 都算在里面,
   * 和 mise 的分母不是一个口径,❌ 拼在一起(会出现「469.0/119.5 MB」)。
   */
  private lastProgress(): InstallProgressReport | undefined {
    if (!this.lastReport && this.measuredBytes === 0) return undefined;
    const base: InstallProgressReport = this.lastReport ?? { phase: 'downloading', elapsedMs: 0 };
    const bytesDone = base.bytesTotal !== undefined ? base.bytesDone ?? 0 : Math.max(base.bytesDone ?? 0, this.measuredBytes);
    return { ...base, ...(bytesDone > 0 ? { bytesDone } : {}), elapsedMs: Date.now() - this.started };
  }

  private touch(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.idle = true; this.attemptAbort.abort(); }, IDLE_MS);
  }

  private run(args: string[], cancellable = true, onOutput?: (line: string) => void, env = this.env) {
    const deadline = args[0] === 'install' ? undefined : AbortSignal.timeout(MISE_COMMAND_TIMEOUT_MS);
    const signals = [...(cancellable ? [this.signal] : []), ...(deadline ? [deadline] : [])];
    return runMiseProcess(this.mise, args, { cwd: this.work, env, ...(signals.length ? { signal: anySignal(signals) } : {}), onOutput });
  }

  private async inventory(toolName: string = this.tool): Promise<InventoryRow[]> {
    const output = await this.run(['ls', '--json', toolName]);
    const entries: unknown = JSON.parse(output);
    // Filtered 'mise ls --json TOOL' is an array; the unfiltered command returns an object.
    if (!Array.isArray(entries) || entries.some((entry: { version?: unknown; install_path?: unknown; installed?: unknown } | null) => !entry || typeof entry.version !== 'string' || typeof entry.install_path !== 'string' || typeof entry.installed !== 'boolean')) throw new Error('Invalid mise installation inventory');
    return entries;
  }

  private async failure(error: unknown): Promise<MiseOperationResult> {
    const cause = error instanceof Error ? error.message : String(error);
    let output = error instanceof MiseCommandError ? error.log : cause;
    let recoveryFailed = false;
    if (this.candidate && !this.candidateExisted && !this.published) {
      try { await this.run(['uninstall', this.tool + '@' + this.candidate], false); }
      catch (cleanupError) { recoveryFailed = true; output += '\nCleanup: ' + String(cleanupError); }
    }
    if (!this.published && this.previousConfig !== undefined) {
      try { await writeFile(this.config, this.previousConfig); }
      catch (restoreError) { recoveryFailed = true; output += '\nRestore configuration: ' + String(restoreError); }
    }
    const artifacts = recoveryFailed ? [{ path: this.work, bytes: null }] : undefined;
    const stage = this.downloading ? { stage: DOWNLOAD_STAGE } : {};
    const last = this.lastProgress();
    const at = last ? { lastProgress: last } : {};
    const type = this.context.signal?.aborted ? 'cancelled' : this.idle ? 'stalled' : 'command-failed';
    log.warn('[mise-installer] 安装没装成', { tool: this.tool, type, registry: this.attemptedSources.at(-1) ?? null, lastProgress: last ?? null, cause, output });
    if (type === 'cancelled') return err({ type, message: 'Installation cancelled.', output, artifacts, ...at });
    if (type === 'stalled') return err({ type, message: 'Installation stopped making progress.', output, idleMs: IDLE_MS, artifacts, ...stage, ...at });
    return err({ type, message: 'Managed installation failed.', cause, output, artifacts, ...stage, ...at });
  }

  private resetAttempt(): void {
    this.candidate = undefined;
    this.candidateExisted = false;
    this.previousConfig = undefined;
    this.published = false;
    this.idle = false;
    this.measuredBytes = 0;
    this.measuredFiles = 0;
    this.lastReport = undefined;
    this.env = this.baseEnv;
    this.attemptAbort = new AbortController();
    this.signal = anySignal([this.operationSignal, this.attemptAbort.signal]);
  }

  private requireRelease(distribution: MiseDistribution, registry: string | null): void {
    if (this.request.version && !sameRelease(distribution.version, this.request.version)) {
      this.downloading = false;
      throw new OtherReleaseError(registry, distribution.version);
    }
  }

  /** No source serves the release the update check reported. Says what each one serves instead. */
  private releaseUnavailable(version: string, sources: Array<{ registry: string | null; version: string | null }>): MiseOperationResult {
    log.warn('[mise-installer] 没有下载源有这个版本', { tool: this.tool, version, sources });
    return err({ type: 'release-unavailable', message: 'No installation source serves release ' + version + '.', version, sources });
  }

  private startMeasurement(distribution: MiseDistribution): void {
    const slug = miseToolSlug(this.tool);
    const measured = [path.join(this.root, 'data', 'downloads', slug), path.join(this.root, 'data', 'installs', slug)];
    // node 也是这一次安装的一部分(第一次装 npm backend 的家时要下 50MB),量它才不会
    // 出现「进度条一动不动、其实正在下 node」。
    // 包本身边下边解进 aube 的 store(`MISE_CACHE_DIR/npm/aube/store`),installs 目录要到最后才长;
    // 下包那一段 mise 的进度行也只数「装完几个包」(实测 61MB 的 CodeBuddy:`97/106 pkgs · 5.9 MiB`
    // 一动不动地挂到装完)—— 不量这里,下得慢一点的包整段都没有进展可看。
    if (distribution.kind === 'npm') {
      measured.push(path.join(this.root, 'data', 'downloads', 'node'), path.join(this.root, 'data', 'installs', 'node'), path.join(this.root, 'cache', 'npm'));
    }
    // store 是各家共用的:量表只数这次开工之后写进来的文件(ctime)。真卡死时读数一点不变。
    // 看门狗问的是「这一分钟有没有动静」,❌ 不是「有没有创新高」:mise 解完 node 会删掉下载包,读数随之下降,
    // 之后 aube store 的真实增长追不回旧高点,按新高判就会把正在装的误判成卡住(Windows 实测,gugu-dev#1838)。
    this.meter = startInstallProgressMeter({
      dirs: measured,
      onSample: (sample) => {
        if (sample.bytesDone === this.measuredBytes && sample.files === this.measuredFiles) return;
        this.measuredBytes = sample.bytesDone;
        this.measuredFiles = sample.files;
        this.touch();
      },
    });
  }

  private installOutputHandler(): (line: string) => void {
    let lastPhase: InstallProgressReport['phase'] | undefined;
    let lastActivity: string | undefined;
    // 进度**不许倒退**(capability.ts 的 INSTALL_PHASES 顺序即先后)。npm 后端一次装两样东西:
    // node 先下完装好,包才开始 `checking package` —— 原样转发就会让界面从「安装中」跳回
    // 「解析中」。这里只挡回退,❌ 不加工数字。
    const phaseRank = (phase: string) => INSTALL_PHASES.indexOf(phase as never);
    return (line: string) => {
      const report = miseProgress(line, Date.now() - this.started);
      if (!report) return;
      // Any change in mise's own tool line is activity, whatever phase it names: aube's `fetching … 412/669 pkgs ·
      // 94.8 MiB` comes after node's `installing` and is held back from the UI below, but its counts are progress.
      const activity = miseLineActivity(line);
      if (activity !== lastActivity) { lastActivity = activity; this.touch(); }
      const behind = lastPhase !== undefined && phaseRank(report.phase) < phaseRank(lastPhase);
      // The package is fetched after Node was installed: keep the word already shown, but say what has arrived.
      if (behind && report.bytesDone === undefined) return;
      if (!behind) lastPhase = report.phase;
      this.progress(behind ? { ...report, phase: lastPhase! } : report);
    };
  }

  private launcherPublisher(executable: string, nodeBin: string | undefined, distribution: MiseDistribution, directory: string) {
    return async (assertOwned: () => void) => {
      // Before the launcher can start a session there: it registers into this directory.
      if (process.platform !== 'win32') await prepareSessionRegistry(directory);
      const temporaryLauncher = path.join(this.work, 'launcher.tmp');
      await writeFile(temporaryLauncher, managedLauncher(executable, nodeBin, distribution.version, distribution.kind === 'npm' ? [] : distribution.args, directory));
      await chmod(temporaryLauncher, 0o755);
      this.signal.throwIfAborted();
      assertOwned();
      await replaceManagedLauncher(temporaryLauncher, this.launcher);
      this.published = true;
    };
  }

  /** The Node an npm package runs on: from the faster mirror, from the other one if that fails. */
  private async installNode(version: string, onOutput: (line: string) => void): Promise<void> {
    let failure: unknown;
    for (const mirror of await rankDownloadMirrors((each) => nodeArchiveUrl(version, each), this.baseEnv)) {
      this.signal.throwIfAborted();
      const env = await installerEnvironment(nodeArchiveUrl(version, mirror), { ...this.baseEnv, ...nodeMirrorEnvironment(mirror) });
      log.info('[mise-installer] Node download source', { version, mirror });
      try {
        await this.run(['install', 'node@' + version], true, onOutput, env);
        return;
      } catch (error) {
        this.signal.throwIfAborted();
        log.warn('[mise-installer] Node download failed', { version, mirror, error: String(error) });
        failure = error;
      }
    }
    throw failure;
  }

  private async runInstall(distribution: MiseDistribution, candidate: string): Promise<void> {
    const repair = this.operation === 'install' && this.candidateExisted;
    const onOutput = this.installOutputHandler();
    // Before the package: mise refuses to install an npm package whose Node is missing.
    if (distribution.kind === 'npm' && !installedVersion(await this.inventory('node'), distribution.node)) {
      await this.installNode(distribution.node, onOutput);
    }
    // Reinstall only the broken tool, not the Node runtime that other agents may be using.
    await this.run(repair ? ['install', '--force', candidate] : ['install', candidate], true, onOutput);
  }

  private async verifyInstallation(distribution: MiseDistribution, installed: InventoryRow | undefined) {
    const directory = managedInstallDirectory(installed, this.root,
      'Mise did not report the requested installation', 'Mise reported an installation outside its managed directory');
    let executable: string;
    let nodeBin: string | undefined;
    if (distribution.kind === 'npm') {
      executable = await resolveNpmExecutable(directory, this.target.binary);
      const nodeRoot = managedInstallDirectory(installedVersion(await this.inventory('node'), distribution.node), this.root,
        'Mise did not report the node runtime this package runs on', 'Mise reported a node runtime outside its managed directory');
      // Windows 的 node 发行包把 node.exe 放在根,别的平台放 bin/ —— 两处都试,都没有就报错。
      const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
      nodeBin = undefined;
      for (const dir of [path.join(nodeRoot, 'bin'), nodeRoot]) {
        try { await access(path.join(dir, nodeName)); nodeBin = dir; break; } catch { /* 下一个候选 */ }
      }
      if (!nodeBin) throw new Error('Managed node runtime has no ' + nodeName);
    } else {
      executable = path.join(directory, distribution.executable);
    }
    // 用它真跑起来时那份环境验(与版本探针、会话同一份)。❌ 安装器自己的环境:为 mise 过滤过,
    // 丢了这一家要钉住的变量 —— Copilot 少了 COPILOT_AUTO_UPDATE=false 就转去跑缓存里更新的那份,
    // 装旧版必然被判「版本对不上」。
    const probeEnv = environmentWithNode(this.request.runEnv ?? process.env, nodeBin);
    // Windows 上 npm 装出来的入口是 `.cmd` 壳,Node 拒绝直接 spawn 它(#5719 家族),要经一层 cmd。
    // `runProgram` 里包壳走 `planDirectSpawn`(与运行时 spawn 同一份转义),超时/取消时整树停 ——
    // execFile 自带的超时只杀得到壳,真程序留成孤儿。
    // ❌ 从前这里手拼 `'"' + executable + '" --version'` 交给 execFile:Node 会把参数里的引号再转义一遍,
    //    cmd 收到的是 `\"C:\...\qwen.cmd\"`,报「系统找不到指定的路径」—— 装是装上了,验收那一步
    //    失败又被回滚,Windows 上所有走 npm 那条托管安装的家(Pi / Qwen …)全都装不上(w1 真机,2026-09-22)。
    if (distribution.kind === 'acp-registry') {
      // ACP 注册表那一形态 ❌ 不执行它验版本:没有确知的 `--version`,跑一次就是起一个服务
      // (antigravity 的 par 自带 Python 运行时,冷启动几秒)。能验的是「cmd 指的文件在、能执行」——
      // 版本号本身来自注册表、写进启动器的发行标记,与 mise 版本目录同源。
      await access(executable, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
        .catch(() => { throw new Error('Installed archive has no executable at ' + distribution.executable); });
    } else {
      await access(executable);
      const actual = await runProgram(executable, ['--version'], {
        env: probeEnv,
        signal: this.signal,
        timeout: 15_000,
      });
      assertInstalledVersion(actual.stdout, distribution.version);
    }
    return this.launcherPublisher(executable, nodeBin, distribution, directory);
  }

  private async verifyExistingInstallation(distribution: MiseDistribution, installed: InventoryRow | undefined) {
    if (this.operation !== 'install' || !installed) return undefined;
    try { return await this.verifyInstallation(distribution, installed); }
    catch { this.signal.throwIfAborted(); return undefined; }
  }

  private async installAttempt(selected: InstallSourceCandidate, old: InventoryRow[]): Promise<MiseOperationResult> {
    this.resetAttempt();
    try {
      this.progress({ phase: 'resolving', elapsedMs: Date.now() - this.started });
      this.downloading = true;
      const distribution = selected.distribution ?? await resolveMiseDistribution(this.target, selected.registry, this.signal);
      this.requireRelease(distribution, selected.registry ?? null);
      this.candidate = distribution.installVersion;
      const installed = installedVersion(old, this.candidate);
      this.candidateExisted = Boolean(installed);
      this.previousConfig = await readFile(this.config, 'utf8');
      await writeFile(this.config, distribution.config);
      // 下载源交给 mise 与 aube:`NPM_CONFIG_REGISTRY`(docs/dev-tools/backends/npm.md)。
      if (distribution.kind === 'npm') this.env = { ...this.env, ...distribution.env };
      this.env = await installerEnvironment(distribution.kind === 'npm' ? distribution.env.NPM_CONFIG_REGISTRY! : distribution.sampleUrl, this.env);
      this.touch();
      const verified = await this.verifyExistingInstallation(distribution, installed);
      if (!verified) {
        this.startMeasurement(distribution);
        await this.runInstall(distribution, this.tool + '@' + this.candidate);
      }
      clearTimeout(this.timer);
      // 取包那一段到这里为止:之后的失败(启动器写不进去、版本对不上)换源不会有任何不同。
      this.downloading = false;
      this.progress({ phase: 'verifying', elapsedMs: Date.now() - this.started });
      const publish = verified ?? await this.verifyInstallation(distribution, installedVersion(await this.inventory(), this.candidate));
      this.signal.throwIfAborted();
      await mkdir(path.dirname(this.launcher), { recursive: true });
      if (this.preparation) await publish(() => {});
      else await withManagedLauncherPublication(publish);
      return ok({ ...(selected.registry ? { registry: selected.registry } : {}) });
    } catch (error) {
      if (error instanceof OtherReleaseError && this.request.version) {
        return this.releaseUnavailable(this.request.version, [{ registry: error.registry, version: error.served }]);
      }
      return this.failure(error);
    } finally {
      clearTimeout(this.timer);
      this.meter?.stop();
    }
  }

  /** Every account's process installs into the computer's folder: one that finds another at this agent waits, and
   * then finds it installed. */
  private async lockWork(): Promise<() => Promise<void>> {
    for (;;) {
      try { return await lockLocalFile(this.work, 'immediate', error => this.abort.abort(error)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error; }
      await sleep(1_000, undefined, { signal: this.operationSignal });
    }
  }

  async perform(): Promise<MiseOperationResult> {
    try {
      this.signal.throwIfAborted();
      try { await access(this.mise); } catch { throw new Error('Bundled installation engine is missing. Reinstall Gugu.'); }
      await mkdir(this.work, { recursive: true });
      this.releaseLock = await this.lockWork();
      try { await access(this.config); } catch { await writeFile(this.config, ''); }
      if (this.operation === 'uninstall') {
        const selected = this.request.selectedPath;
        const legacyBin = managedAgentBinDir();
        const isLegacy = selected && path.dirname(selected).toLowerCase() !== path.dirname(this.launcher).toLowerCase();
        if (!isLegacy) {
          await withManagedLauncherPublication(async assertOwned => {
            await this.run(['uninstall', '--all', this.tool]);
            if ((await this.inventory()).some((entry) => entry.installed)) throw new Error('Mise still reports an installed version after removal');
            assertOwned();
            await rm(this.launcher, { force: true });
            await writeFile(this.config, '');
          });
        } else {
          // Legacy Gugu npm copies predate mise's inventory. Retire only their private package and launchers.
          const packageRoot = path.join(managedAgentNpmRoot(), this.target.package);
          if (!selected.startsWith(managedAgentPrefix() + path.sep)) throw new Error('Selected legacy installation is outside the managed directory');
          await rm(packageRoot, { recursive: true, force: true });
          for (const suffix of ['', '.cmd', '.ps1']) await rm(path.join(legacyBin, this.target.binary + suffix), { force: true });
        }
        return ok();
      }
      // 更新装的是检查报出来的那一个版本 —— 不知道是哪一个就不装(❌ 退回「各源的 latest 里挑一个」:
      // 那正是「提示有新版 → 从没同步的镜像重装旧版」的来路)。
      if (this.operation === 'update' && !this.request.version) throw new Error('An update needs the release the update check reported');
      // Before the first mise command: Windows may examine a new mise.exe for half a minute first.
      this.progress({ phase: 'resolving', elapsedMs: 0 });
      const old = await this.inventory();
      const sourceSelection = await selectInstallSources({ target: this.target, source: this.request.source, env: this.baseEnv,
        signal: this.operationSignal, version: this.request.version });
      // Persist the decision before starting a potentially long download, as one structured line.
      log.info('[mise-installer] Installation source selection', {
        ...sourceSelection.report, operation: this.operation, candidates: sourceSelection.attempts.map(({ registry }) => registry ?? null),
      });
      const otherRelease = sourceSelection.report.sources.filter((fact) => fact.status === 'other-version');
      if (!sourceSelection.attempts.length && this.request.version && otherRelease.length) {
        return this.releaseUnavailable(this.request.version, sourceSelection.report.sources.map((fact) => ({ registry: fact.registry, version: fact.version ?? null })));
      }
      if (!sourceSelection.attempts.length) throw new Error('No compatible platform release is available from the installation sources');
      let result: Result<InstallCommandOutcome, InstallCommandError> = err({ type: 'command-failed', message: 'Managed installation failed.', cause: 'No installation source', output: 'No installation source' });
      for (const selected of sourceSelection.attempts.slice(0, 2)) {
        this.operationSignal.throwIfAborted();
        this.attemptedSources.push(selected.registry ?? null);
        result = await this.installAttempt(selected, old);
        if (!shouldRetryDownload(result, this.operationSignal)) break;
      }
      return result;
    } catch (error) {
      return this.failure(error);
    }
  }
}

function lockCleanupFailure(result: MiseOperationResult, work: string, published: boolean, releaseError: unknown): MiseOperationResult {
  const detail = 'Could not release the installation lock: ' + String(releaseError);
  const artifacts = [{ path: work + '.lock', bytes: null }];
  return result.success
    ? err({ type: 'command-failed', message: published ? 'The new installation is active; lock cleanup failed.' : 'Removal completed; lock cleanup failed.', cause: detail, output: (published ? 'The new installation is active. ' : 'Removal completed. ') + detail, artifacts })
    : err({ ...result.error, message: result.error.message + ' ' + detail,
      ...('output' in result.error ? { output: result.error.output + '\n' + detail, artifacts: [...(result.error.artifacts ?? []), ...artifacts] } : {}) });
}

/** Mise owns downloads, verification, version directories and removal; Gugu owns publication and selection. */
export async function runMiseOperation(context: InstallCommandContext, preparation?: MisePreparation): Promise<MiseOperationResult> {
  const installation = new MiseInstallOperation(context, preparation);
  const result = await installation.perform();
  const { releaseLock } = installation;
  try { await releaseLock?.(); }
  catch (releaseError) {
    return lockCleanupFailure(result, installation.work, installation.published, releaseError);
  }
  return result;
}
