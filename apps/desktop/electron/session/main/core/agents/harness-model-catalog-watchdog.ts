import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { SessionRuntimeCompatibilityError } from '@gugu/session-core/agents/plugins';
import type { HarnessCatalogFailure } from './harness-model-catalog-types';
import { AcpRpcError } from './harness-model-catalog-auth';

/**
 * 停摆上限 —— **不是**握手总预算。这两者的区别就是这一刀的全部。
 *
 * ## 之前那个 20s 总预算是一条设计性赛跑
 *
 * 它判的是「这次握手**总共**用了多久」,而握手时长 = harness 冷启时长,那是台机器性能与当下负载
 * 的函数。实测(2026-08-26 d15):`mimo --version` 光把 99MB bundle 启起来打一行版本号就 3.8s;
 * 它的 ACP 握手冷启 6.99s、热 5.39s;opencode 7.09s。而本仓自己记过 mac1 上 opencode 11.8s
 * 对 d15 3.2s —— **同一个 harness 差 3.7 倍**。于是同一台机器上同一个**健康**的 mimocode,
 * 闲时 18s 报 `ready`、忙时 22s 报 `unavailable`(界面写「读取失败」)。那不是读数,那是掷骰子。
 *
 * ## 换成「进程还有没有动静」
 *
 * 现在判的是**停摆**:进程还活着,但 stdout / stderr 一个字节都不出,持续这么久。
 * 它防的是一种具体的真实故障 —— **adapter 起来了、管道开着、但永不应答**
 * (卡在交互式 stdin 提问,或一个没有超时的网络调用上)。这种进程不会退,`processFailed` 等不到,
 * 不设上限就会永远占着 `inFlight`,那家 harness 的目录从此卡在 `unknown` 直到重启 = 静默失败。
 *
 * ⇒ 关键区别:**总时长再也不参与判决**。一台慢机器上健康的 harness,不管冷启花 5s 还是 50s,
 *   只要它在推进(哪怕只是往 stderr 打启动日志),就永远不会被判死。赛跑消失了。
 *
 * ## 这个数是怎么来的(可判假)
 *
 * 判据是「健康 harness 的**最长静默段**」,不是「健康 harness 的总时长」。实测 d15:
 * - mimo 热启:spawn 后**整整 4.58s 一个字节都没有**,然后直接答 initialize —— 全程最长静默段;
 * - mimo 冷启:3.88s 静默 → stderr 启动日志 → 1.12s → 1.99s;
 * - opencode:3.77s 静默 → 首字节 → 3.21s。
 * ⇒ d15 上健康的最长静默段 ≈ 4.6s。按本仓记录的 mac1/d15 3.7 倍推到 macOS ≈ 17s。
 * 120s 对实测值有 26 倍余量、对 macOS 推算值有 7 倍余量 —— 一个进程 120s 内**一点输出都没有**
 * 已经在任何实测健康行为之外,判它挂了是判决,不是抢跑。
 *
 * ⚠️ 余量之所以敢给这么大,是因为**现在没有人在等它**了:目录读取已挪出关键路径
 * (`lookupHarnessModelCatalog`),这个上限只决定「多久回收一个卡死的进程」,不决定用户等多久。
 * ❌ 反过来说,谁要是把它挪回关键路径,这个数就又变成用户的等待时间 —— 那时该改的是调度,
 *    不是把这个数调小(调小 = 把赛跑原样装回去)。
 *
 * ⚠️ 残留(如实记账):完全不出声的 harness 冷启若真超过 120s,停摆守卫仍会误判。上面那份实测里
 *    最长静默段是 4.58s,离 120s 有 26 倍;真出现了要重新量,❌ 不要顺手调大 —— 那说明这个
 *    形状对那家不成立,得换判据。
 */
const INACTIVITY_LIMIT_MS = 120_000;

/** 实际生效值。测试压到毫秒级来验行为,传 `null` 还原。❌ 生产不改它。 */
let inactivityLimitMs: number = INACTIVITY_LIMIT_MS;
export function __setInactivityLimitForTest(ms: number | null): void {
  inactivityLimitMs = ms ?? INACTIVITY_LIMIT_MS;
}

/**
 * 盯着「还有没有动静」。任何一个字节(stdout 或 stderr)都算推进,把计时重新拉满。
 *
 * ❌ 不用 `setInterval` 轮询:那会把检测精度和轮询周期绑在一起,测试里要嘛不准要嘛得等一整个周期。
 * 每次推进重新 arm 一个 `setTimeout` 是精确的。`unref` 掉,免得它把 node 进程吊在那儿。
 */
/** 探针自己的结论,带上类别 —— 类别由出口决定,❌ 不由错误文案反推。 */
export class ProbeFailure extends Error {
  constructor(readonly failure: HarnessCatalogFailure, message: string) {
    super(message);
    this.name = 'ProbeFailure';
  }
}

/** 出口 → 类别(见 `HarnessCatalogFailure`)。 */
export function failureKind(error: unknown): HarnessCatalogFailure | undefined {
  if (error instanceof ProbeFailure) return error.failure;
  if (error instanceof AcpRpcError) return 'protocol';
  if (error instanceof SessionRuntimeCompatibilityError) return outdatedRuntime(error) ? 'runtime-outdated' : 'runtime-version';
  return undefined;
}

/** The version was read and is below the floor: updating fixes it. A version above a declared ceiling is not this. */
export function outdatedRuntime(error: unknown): { installedVersion: string; supportedFloor: string } | null {
  return error instanceof SessionRuntimeCompatibilityError && error.code === 'runtime-version-unsupported' && !error.unsupportedFrom && error.installedVersion && error.supportedFloor
    ? { installedVersion: error.installedVersion, supportedFloor: error.supportedFloor }
    : null;
}

export function watchForInactivity(
  child: ChildProcessWithoutNullStreams,
  pluginId: string
): { stalled: Promise<never>; stop: () => void } {
  // Codex bounds each initialize attempt itself and resumes its native backfill lease.
  if (pluginId === 'codex') return { stalled: new Promise<never>(() => {}), stop: () => {} };
  let timer: NodeJS.Timeout | undefined;
  let done = false;
  let fire!: (error: Error) => void;
  const stalled = new Promise<never>((_, reject) => {
    fire = reject;
  });
  // 输了 race 的那一边没人接 = 一条 unhandled rejection。空 catch 收掉(结果已不重要)。
  stalled.catch(() => {});

  const arm = (): void => {
    if (done) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      done = true;
      fire(new ProbeFailure('stalled',
        `${pluginId}: ACP 探测停摆 —— 进程仍活着,但已连续 ${inactivityLimitMs}ms 没有任何输出`
      ));
    }, inactivityLimitMs).unref();
  };
  const bump = (): void => arm();

  child.stdout.on('data', bump);
  child.stderr.on('data', bump);
  arm();

  return {
    stalled,
    stop: () => {
      done = true;
      if (timer) clearTimeout(timer);
      child.stdout.off('data', bump);
      child.stderr.off('data', bump);
    },
  };
}
