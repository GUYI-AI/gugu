import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
/**
 * 每家 harness 能跑哪些模型 —— 问 harness 自己，走 ACP 协议的正式出口。
 *
 * ## 为什么不是一张手写表
 *
 * 插件里的 `capabilities.models.modelOptions` 是写死的字面量，harness 出了新模型没有任何东西
 * 会提醒你。实测过它错到什么程度：咕咕静态表钉的 `claude-opus-4-8`，在 claude 2.1.229 里
 * **根本不被识别** —— 原样透传、窗口回落 200000；而 harness 自己报的 `opus[1m]` 解析成
 * `claude-opus-5[1m]`、窗口 1000000。owner 看到的「opus4.8 却只有 200k」与「硬编码」是同一个缺陷。
 *
 * ## 为什么是 ACP 而不是各读各的私有格式
 *
 * ACP 规范里模型清单只有一个正式出口：`session/new` 响应中 `category="model"` 的
 * `configOptions`（`initialize` 的 `agentCapabilities` 不带清单，已逐字核对规范）。
 *
 * 上一版给 codex / claude / mistral / antigravity 各写了一套私有读法，被实测证伪：同一台机器上
 * codex 的 `~/.codex/models_cache.json`（client 0.144.6）报 `gpt-5.6`，而真会话报
 * `gpt-5.6-sol/terra/luna`；更糟的是 `gpt-5.6` 这个 id **codex 0.146.0 根本不认识**
 * （`Model metadata not found`，退回 fallback 元数据 = 连窗口都是错的）。
 * 缓存是上一个 CLI 版本留下的，没人刷。私有格式读到的是「某个时刻的快照」，
 * ACP 读到的是「这条会话真正会用的那份」。
 *
 * 附带好处：同一份 `configOptions` 里还有 `thought_level`（推理档位）与 `model_config`
 * （fast mode / context size），咕咕现在也在硬编码它们 —— 同一条路都能拿。
 *
 * ## id 直接可用（逐家验过，每家都带反例对照）
 *
 * 协议给的只有 `value` / `name` / `description` 三个字段，**没有规范名**，所以拿到的常是别名
 * （`default`、`opus[1m]`、`opencode/big-pickle`）。验过它们在咕咕真正使用的通道上可用：
 * - claude `--model opus[1m]` → 解析成 `claude-opus-5[1m]`、窗口 1M（伪造 id 则原样透传、200K）
 * - codex `-m gpt-5.6-sol` → 无 fallback 警告（伪造 id 有）
 * - opencode `--model opencode/big-pickle` → 真跑出回复（`bogus/nope` 报错）
 *
 * ⚠️ `default` 是**相对**别名：它指「harness 当前推荐的那个」，含义会随 harness 升级而变。
 * 这是用户的本意（选「推荐」），不是缺陷 —— 但界面必须把 `description` 一起显示，否则用户
 * 不知道今天选中的到底是谁。
 *
 * ## 探不到就是探不到
 *
 * ❌ 没有「退回静态表」这条路。harness 没装 / 没登录 / 起不来时，就是**没有模型可选**，
 * 界面据此不渲染选择器（owner 拍板）。列一张用户根本跑不了的模型表，正是咕咕红线里的 fake。
 */
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { platformModelIdFromOption, platformModelIdFromRuntimeOption } from '@shared/platform-model-id';
import { StringDecoder } from 'node:string_decoder';
import { parseCodexPreparation, type CodexPreparation } from '@gugu/core/local/codex-initialize.mjs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnOwnedChild, type OwnedChild } from '@gugu/session-core/exec';
import { defaultEngineTreeOps, signalEngineTree } from '@gugu/session-core/acp/node';
import type { SessionpageLeg } from '@shared/core/sessions/sessions';
import type { AcpPlatformInjection } from '@gugu/session-core/acp';
import type {
  AcpSpawnSpec,
  HarnessCatalogLookup,
  HarnessCatalogState,
  ProbePlatformCredentials,
  ProbePlatformEnvResolver,
} from './harness-model-catalog-types';
import { describe } from './harness-model-catalog-options';
import { suppressBrowserLaunch } from './harness-model-catalog-browser';
import { AcpRpcError } from './harness-model-catalog-auth';
import { ProbeFailure, failureKind, outdatedRuntime, watchForInactivity } from './harness-model-catalog-watchdog';
import { resolveInputsHash } from './harness-model-catalog-identity';
import { isFresh, persistableEntries, type CachedCatalog, type CatalogStore } from './harness-model-catalog-cache-policy';
import { AcpProbeClient } from './harness-model-catalog-probe-client';
import { mergeTrustedSessionMeta } from '../acp/runtime-process/session-meta';
import { createLogger } from '../../../../foundation/lib/logger';

const log = createLogger('harness-model-catalog');

export { suppressBrowserLaunch } from './harness-model-catalog-browser';
export { __setInactivityLimitForTest } from './harness-model-catalog-watchdog';
export { setSpawnIdentityResolver } from './harness-model-catalog-identity';
export { FAILURE_TTL_MS } from './harness-model-catalog-cache-policy';
export type {
  AcpSpawnSpec,
  HarnessCatalogFailure,
  HarnessCatalogLookup,
  HarnessCatalogState,
  HarnessModelChoice,
  ProbePlatformEnvResolver,
} from './harness-model-catalog-types';

/** `null` = 这家插件不说 ACP（→ `unsupported`）；`'not-found'` = 没有这个插件（→ `not-installed`）。 */
type AcpSpawnResolver = (
  pluginId: string,
  /** 这份目录替哪条腿读 —— 腿的配置根可能不同(#6246),起进程的 env 由它定。 */
  leg: SessionpageLeg,
  cwd: string,
  /** 第二遍探测:交给插件 `buildSpawn` 的占位平台载荷(codex 那族);只为把 `thought_level` 读出来。 */
  probePlatform?: AcpPlatformInjection,
  connectionId?: string
) => Promise<AcpSpawnSpec | null | 'not-found'>;

let resolveAcpSpawn: AcpSpawnResolver = async () => null;

export function setAcpSpawnResolver(resolver: AcpSpawnResolver): void {
  resolveAcpSpawn = resolver;
}

let resolveProbePlatformEnv: ProbePlatformEnvResolver = async (pluginId) => {
  throw new Error(`model catalog probe: ${pluginId} needs placeholder credentials but the host installed no resolver`);
};

export function setProbePlatformEnvResolver(resolver: ProbePlatformEnvResolver): void {
  resolveProbePlatformEnv = resolver;
}

/**
 * 一份目录缓存在哪个键下 —— 由组合根按**插件声明**决定(#6246)。
 *
 * 两条腿读同一个配置根的家(绝大多数)两条腿共用一份:再按腿分只会让每家多冷启一次 harness,
 * 换来两份逐字节相同的清单。声明了按腿不同的配置根的家(pi 的 `acpConfigRoot`)才按腿分开 ——
 * 那两份清单真的不同:终端腿读用户自己的 `~/.pi/agent`,ACP 腿读咕咕自有的根。
 * 不注入时每家一份(按插件)。
 */
type CatalogKeyResolver = (pluginId: string, leg: SessionpageLeg) => string;

let resolveCatalogKey: CatalogKeyResolver = (pluginId) => pluginId;

export function setCatalogKeyResolver(resolver: CatalogKeyResolver): void {
  resolveCatalogKey = resolver;
}

let store: CatalogStore | null = null;
export function setCatalogStore(next: CatalogStore | null): void {
  store = next;
  memory = null;
}

/** 落盘内容的内存镜像；没有注入 store 时它就是全部。 */
let memory: Record<string, CachedCatalog> | null = null;
/** 同一家 harness 正在探时，后来的调用等同一个 promise，❌ 不并发起两个进程。 */
const inFlight = new Map<string, Promise<HarnessCatalogState>>();
const invalidated = new WeakSet<Promise<HarnessCatalogState>>();
// Ephemeral facts from this same probe, never persisted as catalog results.
const preparation = new Map<string, CodexPreparation>();

async function loadAll(): Promise<Record<string, CachedCatalog>> {
  if (memory) return memory;
  memory = store ? await store.read().catch(() => ({})) : {};
  return memory;
}

/**
 * 拿这家 harness 的模型目录：缓存新鲜就直接给，否则探一次并落盘。
 *
 * 新鲜与否比的是**这一趟的输入指纹**（见 `CachedCatalog.inputsHash`）：换了一份拷贝、换了配置根、
 * 换了注入的 env，都会自然查不中并重探 —— ❌ 不需要任何人在改配置时记得来清这份缓存。
 * `harnessVersion` 仍由调用方给（agent payload 里本来就有），它作为指纹的一维参与计算。
 * ⚠️ 它认不出**本次运行中**的就地升级：版本只在启动时探一次(#7081)。路径不变、文件换了的那一类
 * 靠身份里那份文件的 stamp 识别(见 `resolveHarnessSpawnIdentity`)。
 * `force` 供界面上的「刷新」用 —— 用户刚装完 / 刚登录完，不该让他等 TTL。
 */
async function ensureCatalog(
  key: string,
  pluginId: string,
  leg: SessionpageLeg,
  inputsHash: string | null,
  connectionId?: string
): Promise<HarnessCatalogState> {
  const running = inFlight.get(key);
  if (running) return running;

  const session = (async (): Promise<HarnessCatalogState> => {
    // @@@catalog-probe-no-spin (#7649):抛出也要缓存终态,否则 lookup 永远返回 unknown 并反复探测。
    // 原因码由界面按当前语言呈现,异常细节只进日志。
    let state: HarnessCatalogState;
    try {
      state = await probeHarnessModelCatalog(pluginId, leg, undefined, (progress) => {
        if (progress) preparation.set(key, progress);
        else preparation.delete(key);
      }, connectionId);
    } catch (error) {
      log.error({ error }, `${pluginId}: 模型目录探测抛出 → 落为 unavailable(界面给原因与重试)`);
      state = {
        kind: 'unavailable',
        reason: 'Model catalog probe failed',
        reasonCode: 'probe-failed',
        ...(pluginId === 'codex' ? codexCatalogFailure(error) : {}),
      };
    }
    const all = await loadAll();
    const probe = inFlight.get(key);
    if (probe && invalidated.has(probe)) return { kind: 'unknown' };
    const next = { ...all, [key]: { state, inputsHash, probedAt: Date.now() } };
    memory = next;
    // 落盘失败不该让这次探测作废 —— 内存里已经有结果，界面照常用。
    await store?.write(persistableEntries(next)).catch((error: unknown) => {
      log.warn({ error }, `${pluginId}: 模型目录缓存落盘失败（本次结果仍可用）`);
    });
    return state;
  })().finally(() => {
    preparation.delete(key);
    inFlight.delete(key);
  });
  inFlight.set(key, session);
  return session;
}

type CatalogOptions = { leg: SessionpageLeg; harnessVersion?: string | null; force?: boolean; connectionId?: string };

function catalogKey(pluginId: string, { leg, connectionId }: CatalogOptions): string {
  const key = resolveCatalogKey(pluginId, leg);
  return connectionId ? `${key}:subscription:${connectionId}` : key;
}

/** Invalidate both catalogs for a removed or expired Codex subscription. An older probe cannot restore them. */
export async function clearCodexSubscriptionModelCatalog(connectionId: string): Promise<void> {
  const all = { ...await loadAll() };
  let changed = false;
  for (const leg of ['acp', 'tui'] as const) {
    const key = catalogKey('codex', { leg, connectionId });
    const pending = inFlight.get(key);
    if (pending) invalidated.add(pending);
    if (!Object.hasOwn(all, key)) continue;
    delete all[key];
    changed = true;
  }
  if (!changed) return;
  memory = all;
  await store?.write(persistableEntries(all)).catch((error: unknown) => {
    log.warn({ error }, 'Codex subscription model cache could not be cleared on disk');
  });
}

export async function getHarnessModelCatalog(pluginId: string, options: CatalogOptions): Promise<HarnessCatalogState> {
  const key = catalogKey(pluginId, options);
  const all = await loadAll();
  const cached = all[key];
  const inputsHash = await resolveInputsHash(pluginId, options.leg, options.harnessVersion ?? null, options.connectionId);
  if (!options.force && cached && isFresh(cached, inputsHash)) return cached.state;
  return ensureCatalog(key, pluginId, options.leg, inputsHash, options.connectionId);
}

/**
 * 此刻能给出的最好答案 —— **绝不等 harness 进程**。这是目录读取离开关键路径的那一刀。
 *
 * ## 为什么必须有这个入口
 *
 * `getHarnessModelCatalog` 缓存不新鲜时会 `await` 一整趟 ACP 握手 = 一次 harness 冷启。
 * 实测(2026-08-26 d15)那是 5.4–7.0s,owner 在 macOS 上实测 mimocode **30s** —— 那 30s 全程
 * 压在 `agents.modelCatalog` 这条 RPC 上,composer 就干等着。
 *
 * 这里把两件事拆开:
 *  · **答**:手上有什么就给什么(新鲜的给新鲜的,只有陈的就给陈的,什么都没有才 `unknown`);
 *  · **探**:该探就在后台探,调用方不等。
 *
 * ## `refreshing` 不是装饰,是契约
 *
 * 它告诉调用方「你手上这份还会变,盯着点」。渲染层据此轮询(见 use-harness-model-catalog.ts);
 * 少了它,`staleTime: Infinity` 的查询会把一份**陈的**清单一直显示到用户重启 app ——
 * 那是把「等 30 秒」换成「一直是错的」,更糟。
 *
 * ## ❌ 不投机预热
 *
 * 触发时机就是「用户问到了这家」,不多也不少。「开机把装了的都预热一遍」被否掉是有实测依据的:
 * 每一家都是一次冷启(mimo 单是 `--version` 就 3.8s),而 macOS 上新可执行文件的首次 execve
 * 要过安全检查且**全机串行** —— 那会把开机拖垮,换来的还多半是用户今天根本不会选的那几家。
 * 「他下一个会切到哪家」没有确定答案,❌ 不猜。
 *
 * ## fail loud
 *
 * 后台那趟的异常不吞:`probeHarnessModelCatalog` 内部已经把失败翻译成 `unavailable` 状态并
 * **写进缓存**(于是下一次轮询就把「读取失败」交到界面上,❌ 不会悄悄继续显示旧清单);
 * 真漏到这一层的只可能是缓存读写自身的异常,那种照原样 `log.error` 报出来。
 */
export async function lookupHarnessModelCatalog(
  pluginId: string,
  options: CatalogOptions
): Promise<HarnessCatalogLookup> {
  const key = catalogKey(pluginId, options);
  const all = await loadAll();
  const cached = all[key];

  // 已经有一趟在跑 ⇒ 这次的答案必然是「陈的 + refreshing」,与指纹无关,先答掉。
  // ❌ 别在这条路上算指纹:渲染层在 refreshing 期间每 700ms 问一次,而算指纹要解析可执行文件
  //(一次 `which`)—— 那会把一条只为说「还在探」的轮询变成每 700ms 一个子进程。
  if (!options.force && inFlight.has(key)) {
    return { state: cached?.state ?? { kind: 'unknown' }, refreshing: true, ...(preparation.has(key) ? { preparation: preparation.get(key) } : {}) };
  }

  const inputsHash = await resolveInputsHash(pluginId, options.leg, options.harnessVersion ?? null, options.connectionId);
  if (!options.force && cached && isFresh(cached, inputsHash)) {
    return { state: cached.state, refreshing: false };
  }

  // 起(或搭上)后台那一趟 —— ❌ 不 await。`inFlight` 保证同一家同时只有一个进程。
  void ensureCatalog(key, pluginId, options.leg, inputsHash, options.connectionId).catch((error: unknown) => {
    log.error({ error }, `${pluginId}: 后台模型目录探测异常退出`);
  });

  // 有陈的就先给陈的:界面留着上一份清单可用,好过闪回「正在读取」。
  return { state: cached?.state ?? { kind: 'unknown' }, refreshing: true, ...(preparation.has(key) ? { preparation: preparation.get(key) } : {}) };
}

/** 测试用：清空内存镜像与在途探测。 */
export function __resetHarnessModelCatalogCache(): void {
  memory = null;
  inFlight.clear();
  preparation.clear();
}

/**
 * 测试用:等所有在途探测收摊。
 *
 * ⚠️ 有了后台探测之后这条是**必须**的,不是讲究:杀进程组发生在 `probeOnce` 的 `finally` 里,
 * 而后台那趟活得比用例长 —— vitest worker 一退,`finally` 根本不会跑,子进程就留成孤儿
 * (实测:跑完一轮 d15 上躺着 4 个 `gugu-fake-acp-…` 假 agent 进程)。CI 机器上这种泄漏会越积越多。
 * ❌ 不能用 `__resetHarnessModelCatalogCache()` 代替:清空 map 只是撒手,不等它们收摊。
 */
export async function __drainProbesForTest(): Promise<void> {
  await Promise.allSettled([...inFlight.values()]);
}

/**
 * 探一家 harness：起 ACP 进程 → initialize → session/new → 读模型清单 → 收摊。
 *
 * 不发任何 prompt，因此不耗额度；实测三家都没有留下会话记录。
 */
/**
 * @@@probe-teardown-not-reading - 收树失败是这棵树的事,不是这次读数的事:它只记日志,❌ 不改探针的结论。
 * 读数在进程答完那一刻就定了;停不下来的树(Windows 上 taskkill /F 已成功、根进程 4s 内仍没退,
 * 用户机 0.3.13 实撞)换成 `unavailable` 只会把一份读好的目录作废,界面再说成「Codex 启动失败」,
 * 而「重试」是再起一棵同样停不下来的树,永远出不来。
 */
async function stopProbeProcess(probe: OwnedChild, pluginId: string): Promise<void> {
  try {
    try {
      signalEngineTree(probe, 'SIGKILL', defaultEngineTreeOps());
    } finally {
      await probe.stop();
    }
  } catch (error) {
    log.error({ error, pid: probe.child.pid }, `${pluginId}: 模型目录探针的进程树没能停下(读数照用)`);
  }
}

/** Read the adapter's structured preparation facts; unrelated stderr is only drained. */
function watchProbePreparation(
  child: ChildProcessWithoutNullStreams,
  changed: (progress: CodexPreparation | null) => void
): () => void {
  const decoder = new StringDecoder('utf8');
  let tail = '';
  let discarding = false;
  const data = (chunk: Buffer) => {
    tail += decoder.write(chunk);
    let end: number;
    while ((end = tail.indexOf('\n')) >= 0) {
      const line = tail.slice(0, end).replace(/\r$/, '');
      tail = tail.slice(end + 1);
      if (!discarding) {
        const progress = parseCodexPreparation(line);
        if (progress !== undefined) changed(progress);
      }
      discarding = false;
    }
    // Native diagnostics may contain arbitrarily long lines. They are not preparation records.
    if (tail.length > 16_384) { tail = ''; discarding = true; }
  };
  child.stderr.on('data', data);
  return () => child.stderr.off('data', data);
}

async function probeOnce(
  pluginId: string,
  leg: SessionpageLeg,
  /**
   * `null` = 第一遍(照用户自己的真实环境)。非 null = 第二遍要叠上去的那份占位凭据,或选中的模型注入连接那份。
   *
   * 三格各有去处:`env` 叠进适配器进程环境,`sessionMeta` 并进 `session/new` 的 `_meta`,
   * `platform` 交给插件的 `buildSpawn` —— 与真会话 Chat UI 注入的三种信封一一对应。
   */
  probeCredentials: ProbePlatformCredentials | null,
  model?: string,
  onPreparation?: (progress: CodexPreparation | null) => void,
  connectionId?: string
): Promise<HarnessCatalogState> {
  // 取真实路径:macOS 的 tmpdir 在 /var → /private/var 这条符号链接后面。插件按 cwd 给的「按次信任」
  // (codex 的 `-c projects."<cwd>"…`)必须和 harness 自己看到的目录逐字相同,否则它当成没标过,
  // 又把信任写回用户的配置文件(#6264)。
  const cwd = await realpath(await mkdtemp(join(tmpdir(), `gugu-model-probe-${pluginId}-`)));
  let probe: OwnedChild<ChildProcessWithoutNullStreams> | null = null;
  let stopPreparation = () => {};
  let release = () => {};
  try {
    try {
      const spec = await resolveAcpSpawn(pluginId, leg, cwd, probeCredentials?.platform, connectionId);
      if (spec === 'not-found') return { kind: 'not-installed' };
      if (!spec) return { kind: 'unsupported' };
      if (spec.release) release = spec.release;

      // ⚠️ 叠放顺序与真会话逐字一致(plugin-host 的 buildAcpSpawn 把 `capabilitySpawnEnv` 放最后)。
      // ⚠️ 只有第二遍(占位)与选中的模型注入连接(会话真用的那份)才加 —— 第一遍必须照用户自己的真实环境读,
      //    否则占位凭据会盖掉**已登录用户**那份真凭据,把一份本来读得好好的目录弄坏,还会把模型钉成一个不存在的 id。
      const env = suppressBrowserLaunch(
        probeCredentials ? { ...spec.env, ...probeCredentials.env } : spec.env
      );

      probe = spawnOwnedChild(spec.command, spec.args, {
        cwd,
        // ❌ 不铺 `...process.env`：真会话拿到的是 `buildAgentEnv` 的白名单（EDITOR/LANG/TZ +
        // agentShellEnvPassThrough），不是整份进程环境。铺了就等于探针在一个会话根本不会有的环境里读模型 ——
        // 那读到的还是「某个环境下的表」，正是这个 PR 要消灭的东西。解析器给什么就是什么。
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        // 真 harness 二进制是 adapter 的**孙**进程。不开进程组，超时后 kill 只杀得掉 adapter，
        // 孙进程留成孤儿；失败态 30s 重探一次，孤儿会一直累积。
        detached: true,
        // 终身出口;首个错误另由下面的 processFailed 变成这次探测的结论,收树失败由 finally 的 stopProbeProcess 记日志。
        onError: (error) => log.warn({ error }, `${pluginId}: 模型目录探针进程错误`),
      }) as OwnedChild<ChildProcessWithoutNullStreams>;
      const child = probe.child;
      if (pluginId === 'codex' && onPreparation) {
        stopPreparation = watchProbePreparation(child, onPreparation);
      }

      // 管道错误走的是 EventEmitter 的抛出路径，`processFailed` 那两个监听（promise 路径）拦不住：
      // adapter 握手前就退时（缺依赖 / 版本不对），往已关闭的 stdin 写 = EPIPE = **崩主进程**。
      // 排空 + 吞掉即可：进程真死了自有 'exit' 去 reject，这里只负责不让它掀桌子。
      child.stdin.on('error', () => {});
      child.stdout.on('error', () => {});
      child.stderr.on('error', () => {});

      // ⚠️ spawn 的失败是**异步事件**，不是抛出：命令不存在时 `spawn()` 正常返回，随后才 emit
      // 'error'。它和握手前的 'exit' 都要及时结束等待，不能等到握手超时。
      const processFailed = new Promise<never>((_, reject) => {
        child.once('error', (error: NodeJS.ErrnoException) => {
          reject(Object.assign(new ProbeFailure('spawn', `spawn ${spec.command}: ${error.message}`), {
            code: error.code,
          }));
        });
        child.once('exit', (code, signal) => {
          reject(new ProbeFailure('exited', `ACP adapter 在握手完成前退出 (code=${code} signal=${signal})`));
        });
      });
      // 输了那一边会在 finally 的 SIGKILL 后带着 'exit' 迟到地 reject。race 已经结束，没人接它 =
      // 一条 unhandled rejection。挂个空 catch 把它收掉（结果已经不重要了）。
      processFailed.catch(() => {});

      const rpc = new AcpProbeClient(child, spec.withheldCommands);
      // 三条**真实**终止条件,一条墙钟都不参与判「快慢」:
      //  · adapter 答了 → 有读数;
      //  · adapter 退了 → `processFailed`(进程自己给的事实);
      //  · adapter 活着但彻底不出声 → 停摆(见 `INACTIVITY_LIMIT_MS` 抬头)。
      const watchdog = watchForInactivity(child, pluginId);
      try {
        const sessionMeta = mergeTrustedSessionMeta(spec.sessionMeta, probeCredentials?.sessionMeta);
        const state = await Promise.race([
          rpc.readCatalog(cwd, sessionMeta, model, spec.modelsInConfigUpdate, spec.authenticateWhenAdvertised,
            // Own route only: a placeholder or connection pass runs on credentials that are not this account.
            probeCredentials ? undefined : spec.readSignIn, spec.modelSource, spec.reviewPermission, spec.liveSettings),
          processFailed,
          watchdog.stalled,
        ]);
        log.info(`${pluginId}: 模型目录 ${describe(state)}`);
        return state;
      } finally {
        watchdog.stop();
      }
    } finally {
      stopPreparation();
      if (probe) await stopProbeProcess(probe, pluginId);
      release();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Only the resolver can confirm absence. ENOENT can mean a missing config, working directory or interpreter.
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const reasonCode = failureKind(error);
    const upgrade = outdatedRuntime(error);
    const state: HarnessCatalogState = code === 'harness-not-installed'
      ? { kind: 'not-installed' }
      : { kind: 'unavailable', reason: message, ...(reasonCode ? { reasonCode } : {}),
        ...(upgrade ? { upgrade } : {}),
        ...(pluginId === 'codex' ? codexCatalogFailure(error) : {}) };
    // ⚠️ 把**协议错误码**单独带出来:logger 序列化 Error 只留 name/message/stack,
    //    而码住在 AcpRpcError 私有的 payload 里 —— 2026-08-26 查 kimi 为什么被判成
    //    「读取失败」时,日志里一个码都看不到,只能靠猜。判错分类的下一步永远是「它到底回了几」。
    const rpcCode = error instanceof AcpRpcError ? error.code() : undefined;
    log.warn({ error, rpcCode }, `${pluginId}: 模型目录探测失败 → ${state.kind}`);
    return state;
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {
      // 临时目录清不掉不该让探测失败。
    });
  }
}

/** Keep explicit Codex startup facts without turning a probe's own ENOENT into an install prompt. */
function codexCatalogFailure(error: unknown) {
  if (error instanceof AcpRpcError) return { startupReason: error.codexStartupReason() };
  const startupReason = codexStartupKind(error, true) ?? 'unknown';
  return startupReason === 'missing' && codexStartupKind(error) !== 'missing' ? {} : { startupReason };
}

/** Verify the bridge read the selected route before attaching its levels to a model choice. */
async function probeRoutedModelCatalog(
  pluginId: string, leg: SessionpageLeg, model: string, routedId: string, customConnectionId?: string,
  onPreparation?: (progress: CodexPreparation | null) => void,
): Promise<HarnessCatalogState> {
  const connection = customConnectionId ? (await (await import('./custom-models')).listCustomModels())
    .find(entry => entry.id === customConnectionId) : undefined;
  if (customConnectionId && !connection) return { kind: 'unavailable', reason: 'The model connection is unavailable' };
  const dir = await mkdtemp(join(tmpdir(), 'gugu-model-probe-route-'));
  try {
    const credentials = await resolveProbePlatformEnv(pluginId, dir, routedId, connection?.name);
    if (credentials.skipReason) return { kind: 'unsupported' };
    const state = await probeOnce(pluginId, leg, credentials, undefined, onPreparation);
    if (state.kind !== 'ready') return state;
    const matches = connection
      ? state.selected === `${connection.name}\\${routedId}`
      : state.selected && platformModelIdFromRuntimeOption(state.selected, [routedId]) === routedId;
    if (!matches) return { kind: 'unavailable', reason: `The bridge did not report the requested model '${routedId}'` };
    return { ...state, targetModel: model };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 探一家 harness 的模型目录 —— **最多两趟**。
 *
 * 第一趟照用户自己的环境读。读到 `ready` 就完了(已登录的用户走的就是这条,与改动前逐字节一致)。
 *
 * 第一趟判成 `auth-required`、**而且一档都没读到**,才跑第二趟:用**占位**中转凭据把进程起起来,单为把
 * `category="thought_level"` 那份档位读出来。没登录也照样回 `session/new` 的家(Claude 的桥:未登录时
 * 第一趟就带回全部 7 档,gugu-dev#1859)第一趟已经有档位,❌ 再冷启动一次只是白等。
 *
 * ## 为什么值得多这一趟
 *
 * 模型清单与推理档位来自同一份 `session/new` 响应。有的家没登录时整份响应都拿不到,于是推理强度那一行
 * **整个不画** —— 而 owner 2026-08-26 定的线是:每家 harness 模型和推理强度都得有,没有本身就是 bug。
 * 用户此刻很可能正打算用**咕咕的**模型跑,那条路根本不需要他登录这家 harness,
 * 却因为这次读不到而失去了调深浅的能力。
 *
 * ## 第二趟只取档位,❌ 不取模型清单
 *
 * 占位凭据钉的是一个不存在的模型 id,由它得出的「模型清单」是**仪器造出来的**,不是读数。
 * 针对具体模型的目录单独探测;匿名读数不能代替该模型的档位。
 * ⇒ 只把 efforts 挂回 `auth-required`,`kind` 保持不变 —— 「没登录」这条事实必须留着,
 *   否则界面没法解释为什么没有 BYOK 模型可选。
 *
 * 第二趟仍需登录就保留第一趟结论;网络、协议或进程失败必须返回真实终态。
 */
export async function probeHarnessModelCatalog(
  pluginId: string,
  leg: SessionpageLeg,
  model?: string,
  onPreparation?: (progress: CodexPreparation | null) => void,
  connectionId?: string
): Promise<HarnessCatalogState> {
  const platformId = model && platformModelIdFromOption(model);
  const custom = customModelRefFromOption(model);
  const routedId = platformId || custom?.modelId;
  if (model && routedId) return probeRoutedModelCatalog(pluginId, leg, model, routedId, custom?.connectionId, onPreparation);
  const first = await probeOnce(pluginId, leg, null, model, onPreparation, connectionId);
  // The placeholder pass exists only to read the levels. A harness that already listed them signed out (Claude's
  // bridge answers `session/new` with every level, gugu-dev#1859) has nothing left for it: ❌ a second cold start.
  if (connectionId || first.kind !== 'auth-required' || first.efforts.length > 0) return first;

  // 占位凭据按这家真会话的 Chat UI 注入信封生成;需要落盘的文档只写进这一趟的临时目录,探完整目录删掉。
  // 支持平台模型却生成不出来就抛;只有插件明确不支持的读数才不适用第二趟。
  // ❌ 把真实配置故障当成「没有凭据」跳过,那正是这一趟从来没跑过的原因
  // (#4069:第二趟从接上那天起静默失效到 10-17)。⚠️ 这条**不能**改成「退回第一趟」:那就是把
  // #4069 原样做回来。抛出去之后由 `ensureCatalog` 落成 `unavailable`(#7649),界面给原因与重试 ——
  // 响亮的落点是那里,不是让用户盯着一个转不完的圈。
  const scratchDir = await mkdtemp(join(tmpdir(), `gugu-probe-creds-${pluginId}-`));
  try {
    const probeCredentials = await resolveProbePlatformEnv(pluginId, scratchDir);
    if (probeCredentials.skipReason === 'platform-unsupported') return first;
    const second = await probeOnce(pluginId, leg, probeCredentials, model, onPreparation);
    if (second.kind === 'ready') {
      log.info(`${pluginId}: 未登录,但占位凭据那趟读到 ${second.efforts.length} 档推理强度`);
      // Its commands are the engine's own too, as its levels are (gugu-dev#1644: a person on Gugu's models never signs in here).
      return { ...first, efforts: second.efforts, selectedEffort: second.selectedEffort, permissionModes: second.permissionModes, reviewerAvailable: second.reviewerAvailable, cliVersion: second.cliVersion, ...(second.commands ? { commands: second.commands } : {}) };
    }
    return second.kind === 'auth-required' ? first : second;
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}
