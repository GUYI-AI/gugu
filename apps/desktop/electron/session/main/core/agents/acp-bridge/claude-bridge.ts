/**
 * 聊天面板用的 Claude 桥接,按**用户自己这份 Claude 的版本**配(#6394)。
 *
 * 桥接(`@gugu-acp/claude-agent-acp`)夹在咕咕与用户自装、会自更新的 Claude 之间。官方的对应关系是
 * 一对一、没有兼容区间;把桥接定死在安装包里,用户的 Claude 一升级就失配 —— 2.1.270 改了「空闲」信号的
 * 节奏,定死的 0.75.1 让被插过消息的回合永不结束。⇒ 桥接跟着 CLI 走,Selenium Manager 那种做法:
 *
 * 1. 读用户这份 Claude 的版本(按路径 + mtime + 大小记住,换了/升级了才重读);
 * 2. 手上的配对表 = 随包的 `@gugu-acp/compat` 与上次联网拿到的那份里**较新**的一份;
 * 3. 只有这份 Claude 比表里知道的都新,才联网取最新的表(同一版本查到过,6 小时内不再查)。
 *    查表在**后台**:这一次按手上的表选(最新那一版没有上限,新 CLI 落在它身上),查到新桥下一次再用;
 * 4. 按表选出管这个版本的发布:就是随包那份 → 用随包的;否则用缓存里的,没有就下载(npm,随包的 npm CLI)。
 *
 * 下载是共享任务:同一版本只装一次,会话与模型目录探针都等同一个结果。真会话启动还经
 * `wait.onWaiting` 把这一步报到启动进度里。
 *
 * 用户看到的、实际在跑的,始终是他自己装的那份 Claude(`CLAUDE_CODE_EXECUTABLE`);这里只换桥接。
 * 前置读取失败保持原有随包策略;一旦选定需下载的配对桥,下载失败沿现有错误边界报告,由用户重试。
 */
import { join } from 'node:path';
import { createLogger } from '../../../../../foundation/lib/logger';
import {
  newerCompat,
  pickRelease,
  shouldRefreshCompat,
  type CompatCheck,
  type VersionedCompat,
} from './pairing';

const log = createLogger('acp-bridge/claude');

/**
 * 配对表里管 Claude 桥的那一格:**ACP v2 的桥**(1.5.0 起)。这一版宿主只讲 v2(`connectStdioAcpV2`),
 * 讲 v1 的桥留在冻结的旧格 `claude-agent-acp` 里,只给讲 v1 的旧宿主读 —— 新宿主看不见它们,
 * 旧宿主也看不见这一格,两边都不会配到一座自己没见过协议的桥。
 */
export const CLAUDE_BRIDGE_KEY = 'claude-agent-acp-v2';

export type ClaudeBridgeDeps = {
  /** 用户这份 Claude 的 `--version`;读不出 = null。 */
  probeCliVersion(cliPath: string, env: Record<string, string>): Promise<string | null>;
  /** 随包的桥接版本 + 随包的配对表。 */
  readBundled(): { bridgeVersion: string; compat: VersionedCompat };
  /** 联网取最新的 `@gugu-acp/compat`。 */
  fetchLatestCompat(env: Record<string, string>): Promise<VersionedCompat>;
  readCache(cacheDir: string): { compat: VersionedCompat | null; lastCheck: CompatCheck | null };
  writeCache(cacheDir: string, data: { compat: VersionedCompat | null; lastCheck: CompatCheck | null }): Promise<void>;
  /** 把 `spec` 装进 `destDir`(原子:装完才出现)。 */
  installBridge(spec: string, destDir: string, env: Record<string, string>): Promise<void>;
  exists(path: string): boolean;
  now(): number;
};

/** 缓存里某个桥接版本的入口。 */
function cachedBridgeEntry(cacheDir: string, packageName: string, version: string): string {
  return join(cacheDir, `${CLAUDE_BRIDGE_KEY}@${version}`, 'node_modules', ...packageName.split('/'), 'dist', 'index.js');
}

/**
 * 会话启动等桥接下载时的两个回调:开始等(带上正在下的那一版,`<包>@<版本>`)与等完(成败都调)。
 * 命中随包 / 缓存时两个都不调 —— 启动进度里就不会多出这一步。
 */
export type BridgeWait = {
  onWaiting(bridge: string): void;
  onSettled(): void;
};

/** 按安装目录合并的下载:同一版本只装一次。失败传给所有等待者。 */
const installs = new Map<string, Promise<void>>();
/** 按「缓存目录 × CLI 版本」合并的后台查表。 */
const refreshes = new Map<string, Promise<void>>();

/**
 * 返回入口路径;`undefined` 沿既有前置读取策略或配对表选择使用随包版本。所有调用者都等所需的配对桥,
 * `wait` 只负责真会话的启动进度。失败抛给现有调用边界,不改用另一版本。
 */
export async function resolveClaudeBridgeEntry(opts: {
  cliPath: string;
  env: Record<string, string>;
  cacheDir: string;
  deps: ClaudeBridgeDeps;
  wait?: BridgeWait;
}): Promise<string | undefined> {
  const { cliPath, env, cacheDir, deps, wait } = opts;
  let bundled: ReturnType<ClaudeBridgeDeps['readBundled']>;
  try {
    bundled = deps.readBundled();
  } catch (error) {
    log.warn({ err: String(error) }, 'bundled bridge or compat table unreadable; using the bundled bridge');
    return undefined;
  }
  const cache = safeReadCache(deps, cacheDir);
  const known = newerCompat(bundled.compat, cache.compat)!;

  const cliVersion = await deps.probeCliVersion(cliPath, env).catch(() => null);
  if (!cliVersion) {
    log.warn({ cliPath }, 'could not read the Claude CLI version; using the bundled bridge');
    return undefined;
  }

  const bridge = known.table.bridges[CLAUDE_BRIDGE_KEY];
  if (!bridge) {
    // 随包的表就有这一格;连它都没有是打包坏了。❌ 退回哪座桥都不对:那座桥讲什么协议没人声明过。
    throw new Error(`compat table ${known.compatVersion} has no ${CLAUDE_BRIDGE_KEY} releases`);
  }

  if (shouldRefreshCompat({ bridge, cliVersion, lastCheck: cache.lastCheck, now: deps.now() })) {
    refreshCompatInBackground({ cliVersion, env, cacheDir, deps, cachedCompat: cache.compat });
  }

  const pick = pickRelease(bridge, cliVersion);
  const version = pick.release.version;
  const facts = { cliVersion, bridgeVersion: version, reason: pick.reason, compatVersion: known.compatVersion };
  if (pick.reason === 'below-lowest') {
    log.warn(facts, 'Claude CLI is older than every release in the compat table; using the lowest release');
  }
  if (version === bundled.bridgeVersion) {
    log.info(facts, 'claude bridge paired: bundled');
    return undefined;
  }

  const entry = cachedBridgeEntry(cacheDir, bridge.package, version);
  if (deps.exists(entry)) {
    log.info({ ...facts, entry }, 'claude bridge paired: cached');
    return entry;
  }
  const spec = `${bridge.package}@${version}`;
  const installed = ensureInstalled({ spec, entry, destDir: join(cacheDir, `${CLAUDE_BRIDGE_KEY}@${version}`), env, deps, facts });
  wait?.onWaiting(spec);
  try {
    await installed;
  } finally {
    wait?.onSettled();
  }
  log.info({ ...facts, entry }, 'claude bridge paired: downloaded');
  return entry;
}

/** 共享的下载任务:同一个入口只装一次;装完入口还不在也报错。 */
function ensureInstalled(opts: {
  spec: string;
  entry: string;
  destDir: string;
  env: Record<string, string>;
  deps: ClaudeBridgeDeps;
  facts: Record<string, unknown>;
}): Promise<void> {
  const { spec, entry, destDir, env, deps, facts } = opts;
  const running = installs.get(entry);
  if (running) return running;
  const session = deps.installBridge(spec, destDir, env).then(
    () => {
      if (deps.exists(entry)) return;
      throw new Error(`Claude 配对桥接 ${spec} 安装后找不到入口：${entry}`);
    },
    (error: unknown) => {
      log.warn({ ...facts, err: String(error) }, 'could not download the paired claude bridge');
      throw new Error(`无法下载 Claude 配对桥接 ${spec}：${String(error)}`, { cause: error });
    },
  );
  installs.set(entry, session);
  void session.then(() => installs.delete(entry), () => installs.delete(entry));
  return session;
}

/** 后台取最新的配对表,查到了才记下这次查过;查不到不记,下一次会话照常再查。 */
function refreshCompatInBackground(opts: {
  cliVersion: string;
  env: Record<string, string>;
  cacheDir: string;
  deps: ClaudeBridgeDeps;
  cachedCompat: VersionedCompat | null;
}): void {
  const { cliVersion, env, cacheDir, deps, cachedCompat } = opts;
  const key = `${cacheDir}\u0000${cliVersion}`;
  if (refreshes.has(key)) return;
  const session = deps.fetchLatestCompat(env).then(
    (fetched) => {
      return safeWriteCache(deps, cacheDir, {
        compat: newerCompat(cachedCompat, fetched),
        lastCheck: { cli: cliVersion, at: deps.now() },
      });
    },
    (error: unknown) => {
      log.warn({ cliVersion, err: String(error) }, 'could not fetch the latest compat table');
    },
  );
  refreshes.set(key, session);
  void session.finally(() => refreshes.delete(key));
}

function safeReadCache(deps: ClaudeBridgeDeps, cacheDir: string): ReturnType<ClaudeBridgeDeps['readCache']> {
  try {
    return deps.readCache(cacheDir);
  } catch (error) {
    log.warn({ err: String(error) }, 'bridge cache unreadable; ignoring it');
    return { compat: null, lastCheck: null };
  }
}

async function safeWriteCache(deps: ClaudeBridgeDeps, cacheDir: string, data: Parameters<ClaudeBridgeDeps['writeCache']>[1]): Promise<void> {
  try {
    await deps.writeCache(cacheDir, data);
  } catch (error) {
    log.warn({ err: String(error) }, 'could not write the bridge cache');
  }
}
