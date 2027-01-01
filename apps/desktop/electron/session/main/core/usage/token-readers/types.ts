/**
 * 各家 CLI 的 token 记录读取器。咕咕自己不记 token —— 引擎把每一次请求的用量写在它自己的会话记录里,
 * 这里按 `sessions.provider_session_id` 找到**属于咕咕会话**的那几份记录,读出用量。
 *
 * 加一家 = 在 `token-readers/` 下加一个文件实现 {@link TokenLogReader},再把引擎名加进 `TOKEN_USAGE_ENGINES`、读取器登记进
 * `registry.ts`。读取器之外不按引擎名分支。
 *
 * 「没有计数」与「读不到」分开:记录里没写计数 = 不产条目;读记录时出错 = 抛出,扫描沿用这份记录上次读出的条目。
 * 没有读取器的引擎 token 记 0(契约允许,用量页照样显示它的会话数与时长)。
 */
import type { TokenUsageEngine } from '@gugu/core/shared/usage/dailyUsage';
import type { ParsedLogFile } from '../token-log-file';
import type { TokenScanStats } from '../token-scan';

/** 一次请求(或一段累计差)的用量。 */
export type TokenEntry = {
  /**
   * 去重键。同一次请求会在日志里出现多遍(claude 一条消息按内容块写多行;分叉/续接会把历史整段复制进新文件),
   * 全局按这个键只算一次。
   */
  key: string;
  /** 请求发生的时刻(epoch 毫秒);归天在汇总时按本地时区做,缓存里不存「天」,换时区也不失真。 */
  ts: number;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Claude snapshot quality. Absent on retained legacy history; never reconstruct buckets independently. */
  quality?: { complete: boolean; fields: number };
  /** Previous identity, used only for legacy history and verified Codex fork-prefix matching. */
  legacyKey?: string;
};

/** 读取器在一份文件里逐行推进时带着的状态(codex 要记上一条累计值与当前模型;claude 不需要)。 */
export type ReaderState = Record<string, unknown> | null;

/** 一份记录的缓存:`usage_token_file_cache` 的一行。 */
export type CachedRecord = { size: number; mtimeMs: number; parsed: ParsedLogFile };

export type ReadContext = { providerSessionId: string; refreshSinceMs: number; stats: TokenScanStats };

/** 咕咕跑这一家用的配置根与环境,以及会话时间线找这一家记录的候选位置(`session-timeline/locate.ts`)。 */
export type ReaderHome = { root: string; env: Record<string, string>; records: readonly string[] };

export type TokenLogReader = {
  /** 与 `sessions.provider` 相同。 */
  provider: TokenUsageEngine;
  /** 记录所在的根(目录或库文件),只在主进程调。不写 = 插件 `nativeHome` 声明的配置根。 */
  roots?(home: ReaderHome): string[];
  /**
   * 在这些根下,找出属于这些会话的记录。返回 sessionId → 记录键列表(文件路径,或库里的一条会话)。
   * 一次扫描只列一遍目录,❌ 不按会话逐个 glob。
   */
  locate(roots: readonly string[], providerSessionIds: ReadonlySet<string>): Promise<Map<string, string[]>>;
  /** 读一份记录。没变就原样返回 `known`。 */
  read(key: string, known: CachedRecord | undefined, context: ReadContext): Promise<CachedRecord>;
  /** 分叉复制的历史不能靠条目键认出时,按引擎记录的分叉关系改写各份记录要计的条目。 */
  canonicalize?(files: readonly { path: string; parsed: ParsedLogFile }[]): Map<string, readonly TokenEntry[]>;
};

/** 按行写的 JSONL 记录怎么读出用量(`token-log-file.ts` 的 `jsonlRecords`)。 */
export type LineReader = {
  initialState(context?: { path: string; providerSessionId?: string }): ReaderState;
  /** 廉价的字符串预筛:不可能带用量的行直接跳过 JSON.parse(日志大头是对话正文)。 */
  mayCarryUsage(line: string): boolean;
  /** 一行已解析的 JSON → 一条用量(或 null)。可以改写 state。纯函数,不碰磁盘。 */
  readLine(entry: Record<string, unknown>, state: ReaderState): TokenEntry | null;
  /** 引擎会原地改写整份文件:每次从头读,同一个位置(这里返回的值)以最后一行为准。 */
  rewrites?(entry: TokenEntry): string;
};

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function timestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}
