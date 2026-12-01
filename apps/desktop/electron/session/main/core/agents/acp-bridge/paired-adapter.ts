/**
 * 适配器(ACP 桥)按**用户自己这份 CLI 的版本**配(#6394;从 Claude 专用推广到每一家)。
 *
 * 适配器夹在咕咕与用户自装、会自更新的 CLI 之间。上游的对应关系是一对一、没有兼容区间;把适配器定死在
 * 安装包里,用户的 CLI 一升级就失配 —— Claude 2.1.270 改了「空闲」信号的节奏,定死的 0.75.1 让被插过
 * 消息的回合永不结束。⇒ 适配器跟着 CLI 走,Selenium Manager 那种做法:
 *
 * 1. 读用户这份 CLI 的版本(按路径 + mtime + 大小记住,换了/升级了才重读);
 * 2. 手上的配对表 = 随包的 `@gugu-acp/compat` 与上次联网拿到的那份里**较新**的一份;
 * 3. 只有这份 CLI 比表里知道的都新,才联网取最新的表(同一版本 6 小时内只查一次)。
 *    查表在**后台**:这一次按手上的表选(最新那一版没有上限,新 CLI 落在它身上,标「未验证」),
 *    查到新的下一次再用;
 * 4. 按表选出管这个版本的发布:就是随包那份 → 用随包的;否则用缓存里的,没有就下载(npm,随包的 npm CLI)。
 *
 * 下载是共享任务:同一版本只装一次,会话、模型目录探针、agent 管理的预取都等同一个结果。
 * 每一步都经 `report` 报出这一家的适配器读数(agent 管理把它并进安装状态)。
 *
 * 用户看到的、实际在跑的,始终是他自己装的那份 CLI;这里只换适配器。失败沿调用边界响亮地报,
 * ❌ 改用另一版本。
 */
import { join } from 'node:path';
import type { AgentAdapterStatus } from '@shared/core/agents/agent-payload';
import { createLogger } from '../../../../../lib/logger';
import {
  isVerifiedCli,
  newerCompat,
  pickRelease,
  shouldRefreshCompat,
  type CompatBridge,
  type CompatCheck,
  type VersionedCompat,
} from './pairing';

const log = createLogger('acp-bridge/paired');

/** 一家声明的配对适配器(插件 `acp.bridge` 里 `kind:'package'` 且带 `compat` 的那种)。 */
export type PairedAdapterSpec = {
  providerId: string;
  /** 配对表里管这一家的那一格。 */
  cell: string;
  /** 包内入口(`dist/index.js`)。 */
  entry: string;
  /** 随包时装在哪个别名下;不给 = 不随包,一定从缓存或下载来。 */
  bundledAlias?: string;
  /** 这一家 `--version` 输出里认哪一行。 */
  versionLine?: RegExp;
};

export type PairedAdapterDeps = {
  /** 用户这份 CLI 的 `--version`;读不出 = null。 */
  probeCliVersion(cliPath: string, env: Record<string, string>, versionLine?: RegExp): Promise<string | null>;
  /** 随包的配对表。 */
  readBundledCompat(): VersionedCompat;
  /** 随包装在 `alias` 下的那份适配器的版本。 */
  readBundledVersion(alias: string): string;
  /** 联网取最新的 `@gugu-acp/compat`。 */
  fetchLatestCompat(env: Record<string, string>): Promise<VersionedCompat>;
  readCache(cacheDir: string): { compat: VersionedCompat | null; lastCheck: CompatCheck | null };
  writeCache(cacheDir: string, data: { compat: VersionedCompat | null; lastCheck: CompatCheck | null }): void;
  /** 把 `spec` 装进 `destDir`(原子:装完才出现)。 */
  installAdapter(spec: string, destDir: string, env: Record<string, string>): Promise<void>;
  exists(path: string): boolean;
  now(): number;
};

/**
 * 会话启动等适配器下载时的两个回调:开始等(带上正在下的那一版,`<包>@<版本>`)与等完(成败都调)。
 * 命中随包 / 缓存时两个都不调 —— 启动进度里就不会多出这一步。
 */
export type BridgeWait = {
  onWaiting(bridge: string): void;
  onSettled(): void;
};

/** 缓存里某一格、某个版本的目录(`<格>@<版本>`;Claude 从前的缓存就是这个名字,原样复用)。 */
export function cachedAdapterDir(cacheDir: string, cell: string, version: string): string {
  return join(cacheDir, `${cell}@${version}`);
}

/** 缓存里某个适配器版本的入口。 */
export function cachedAdapterEntry(cacheDir: string, cell: string, packageName: string, version: string, entry: string): string {
  return join(cachedAdapterDir(cacheDir, cell, version), 'node_modules', ...packageName.split('/'), ...entry.split('/'));
}

/** 按安装目录合并的下载:同一版本只装一次。失败传给所有等待者。 */
const installs = new Map<string, Promise<void>>();
/** 按「缓存目录 × 格 × CLI 版本」合并的后台查表。 */
const refreshes = new Map<string, Promise<void>>();

type Plan =
  | { kind: 'bundled'; status: AgentAdapterStatus }
  | { kind: 'cached'; status: AgentAdapterStatus; entry: string }
  | { kind: 'download'; status: AgentAdapterStatus; entry: string; packageSpec: string; destDir: string };

type Known = { bundledVersion: string | null; compat: VersionedCompat; cachedCompat: VersionedCompat | null; lastCheck: CompatCheck | null };

/** 随包的表与版本 + 缓存的表。随包的读不出:随包的家沿用随包那份(`null`),不随包的家当场报。 */
function readKnown(spec: PairedAdapterSpec, cacheDir: string, deps: PairedAdapterDeps): Known | null {
  let bundled: { compat: VersionedCompat; version: string | null };
  try {
    bundled = {
      compat: deps.readBundledCompat(),
      version: spec.bundledAlias ? deps.readBundledVersion(spec.bundledAlias) : null,
    };
  } catch (error) {
    if (!spec.bundledAlias) {
      throw new Error(`${spec.providerId} 的适配器配对表读不出(随包的 @gugu-acp/compat):${String(error)}`, { cause: error });
    }
    log.warn({ provider: spec.providerId, err: String(error) }, 'bundled adapter or compat table unreadable; using the bundled adapter');
    return null;
  }
  const cache = safeReadCache(deps, cacheDir);
  return {
    bundledVersion: bundled.version,
    compat: newerCompat(bundled.compat, cache.compat)!,
    cachedCompat: cache.compat,
    lastCheck: cache.lastCheck,
  };
}

function cellOf(spec: PairedAdapterSpec, known: Known): CompatBridge {
  const cell = known.compat.table.bridges[spec.cell];
  // 随包的表就有这一格;连它都没有是打包坏了。❌ 退回哪个适配器都不对:那一版讲什么协议没人声明过。
  if (!cell) throw new Error(`compat table ${known.compat.compatVersion} has no ${spec.cell} releases`);
  return cell;
}

/** 这一家、这个 CLI 版本该用哪一版、从哪来。纯读盘,不下载。 */
function planFor(spec: PairedAdapterSpec, cliVersion: string, known: Known, cacheDir: string, deps: PairedAdapterDeps): Plan {
  const cell = cellOf(spec, known);
  const pick = pickRelease(cell, cliVersion);
  const version = pick.release.version;
  const base = { package: cell.package, version, cliVersion, verified: isVerifiedCli(cell, cliVersion) };
  if (pick.reason === 'below-lowest') {
    log.warn({ provider: spec.providerId, cliVersion, version }, 'CLI is older than every release in the compat table; using the lowest release');
  }
  if (version === known.bundledVersion) return { kind: 'bundled', status: { ...base, source: 'bundled' } };
  const entry = cachedAdapterEntry(cacheDir, spec.cell, cell.package, version, spec.entry);
  if (deps.exists(entry)) return { kind: 'cached', status: { ...base, source: 'cached' }, entry };
  return {
    kind: 'download',
    status: { ...base, source: 'missing' },
    entry,
    packageSpec: `${cell.package}@${version}`,
    destDir: cachedAdapterDir(cacheDir, spec.cell, version),
  };
}

/**
 * 会话启动解析入口。返回入口路径;`undefined` = 用随包那份。所有调用者都等所需的配对适配器,
 * `wait` 只负责真会话的启动进度。失败抛给现有调用边界,不改用另一版本。
 */
export async function resolvePairedAdapterEntry(opts: {
  spec: PairedAdapterSpec;
  cliPath: string;
  env: Record<string, string>;
  cacheDir: string;
  deps: PairedAdapterDeps;
  report: (status: AgentAdapterStatus) => void;
  wait?: BridgeWait;
}): Promise<string | undefined> {
  const { spec, cliPath, env, cacheDir, deps, report, wait } = opts;
  const known = readKnown(spec, cacheDir, deps);
  if (!known) return undefined;

  const cliVersion = await deps.probeCliVersion(cliPath, env, spec.versionLine).catch(() => null);
  if (!cliVersion) {
    if (spec.bundledAlias) {
      log.warn({ provider: spec.providerId, cliPath }, 'could not read the CLI version; using the bundled adapter');
      return undefined;
    }
    throw new Error(`读不出 ${spec.providerId} CLI 的版本(${cliPath} --version),无法为它配适配器`);
  }

  if (shouldRefreshCompat({ bridge: cellOf(spec, known), cliVersion, lastCheck: known.lastCheck, now: deps.now() })) {
    refreshCompatInBackground({ cell: spec.cell, cliVersion, env, cacheDir, deps, cachedCompat: known.cachedCompat });
  }

  const plan = planFor(spec, cliVersion, known, cacheDir, deps);
  const facts = { provider: spec.providerId, cliVersion, adapterVersion: plan.status.version, compatVersion: known.compat.compatVersion };
  if (plan.kind !== 'download') {
    report(plan.status);
    log.info(facts, `adapter paired: ${plan.kind}`);
    return plan.kind === 'cached' ? plan.entry : undefined;
  }
  const installed = download(spec, plan, env, deps, report);
  wait?.onWaiting(plan.packageSpec);
  try {
    await installed;
  } finally {
    wait?.onSettled();
  }
  log.info({ ...facts, entry: plan.entry }, 'adapter paired: downloaded');
  return plan.entry;
}

/**
 * agent 管理读这一家的适配器:CLI 版本已由宿主依赖探针读出。缺就在后台下(预取,不等),
 * 读数经 `report` 报出;下载失败也只报,不抛 —— 预取不是任何人的调用边界。
 */
export function ensurePairedAdapter(opts: {
  spec: PairedAdapterSpec;
  cliVersion: string;
  env: Record<string, string>;
  cacheDir: string;
  deps: PairedAdapterDeps;
  report: (status: AgentAdapterStatus) => void;
}): void {
  const { spec, cliVersion, env, cacheDir, deps, report } = opts;
  let plan: Plan;
  try {
    const known = readKnown(spec, cacheDir, deps);
    if (!known) return;
    plan = planFor(spec, cliVersion, known, cacheDir, deps);
  } catch (error) {
    log.warn({ provider: spec.providerId, err: String(error) }, 'could not plan the paired adapter');
    report({ package: null, version: null, cliVersion, verified: false, source: 'failed', error: String(error) });
    return;
  }
  if (plan.kind !== 'download') {
    report(plan.status);
    return;
  }
  void download(spec, plan, env, deps, report).catch(() => {
    /* 已经报成 failed;预取没有调用边界可抛 */
  });
}

/** 共享的下载任务:同一个入口只装一次;装完入口还不在也报错。开始与结束都报读数。 */
function download(
  spec: PairedAdapterSpec,
  plan: Extract<Plan, { kind: 'download' }>,
  env: Record<string, string>,
  deps: PairedAdapterDeps,
  report: (status: AgentAdapterStatus) => void,
): Promise<void> {
  const running = installs.get(plan.entry);
  if (running) return running;
  report({ ...plan.status, source: 'downloading' });
  const task = deps.installAdapter(plan.packageSpec, plan.destDir, env).then(
    () => {
      if (deps.exists(plan.entry)) return;
      throw new Error(`${spec.providerId} 的配对适配器 ${plan.packageSpec} 安装后找不到入口:${plan.entry}`);
    },
    (error: unknown) => {
      log.warn({ provider: spec.providerId, spec: plan.packageSpec, err: String(error) }, 'could not download the paired adapter');
      throw new Error(`无法下载 ${spec.providerId} 的配对适配器 ${plan.packageSpec}:${String(error)}`, { cause: error });
    },
  ).then(
    () => report({ ...plan.status, source: 'cached' }),
    (error: unknown) => {
      report({ ...plan.status, source: 'failed', error: error instanceof Error ? error.message : String(error) });
      throw error;
    },
  );
  installs.set(plan.entry, task);
  void task.then(() => installs.delete(plan.entry), () => installs.delete(plan.entry));
  return task;
}

/** 后台取最新的配对表并记下这次查过;查不到也记,免得每开一次会话就查一次。 */
function refreshCompatInBackground(opts: {
  cell: string;
  cliVersion: string;
  env: Record<string, string>;
  cacheDir: string;
  deps: PairedAdapterDeps;
  cachedCompat: VersionedCompat | null;
}): void {
  const { cell, cliVersion, env, cacheDir, deps, cachedCompat } = opts;
  const key = `${cacheDir}\u0000${cell}\u0000${cliVersion}`;
  if (refreshes.has(key)) return;
  const task = deps.fetchLatestCompat(env).then(
    (fetched) => fetched,
    (error: unknown) => {
      log.warn({ cell, cliVersion, err: String(error) }, 'could not fetch the latest compat table');
      return null;
    },
  ).then((fetched) => {
    safeWriteCache(deps, cacheDir, {
      compat: newerCompat(cachedCompat, fetched),
      lastCheck: { cli: cliVersion, at: deps.now() },
    });
  });
  refreshes.set(key, task);
  void task.finally(() => refreshes.delete(key));
}

function safeReadCache(deps: PairedAdapterDeps, cacheDir: string): ReturnType<PairedAdapterDeps['readCache']> {
  try {
    return deps.readCache(cacheDir);
  } catch (error) {
    log.warn({ err: String(error) }, 'adapter cache unreadable; ignoring it');
    return { compat: null, lastCheck: null };
  }
}

function safeWriteCache(deps: PairedAdapterDeps, cacheDir: string, data: Parameters<PairedAdapterDeps['writeCache']>[1]): void {
  try {
    deps.writeCache(cacheDir, data);
  } catch (error) {
    log.warn({ err: String(error) }, 'could not write the adapter cache');
  }
}
