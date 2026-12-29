import { isAbsolute, join } from 'node:path';
import { agentHomesHome, agentHomeSegments } from '@gugu/session-core/agents/plugins';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { and, asc, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { LocalUsageRequest, LocalUsageSnapshot } from '@gugu/core/shared/usage/dailyUsage';
import { resolveAgentHomeEnv, resolveAgentHomeRoot } from '@main/core/agents/agent-home';
import { db } from '@main/db/client';
import { sessionRunIntervals, sessions, usageTokenFileCache } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { UNKNOWN_ENGINE, combineLocalUsage } from './combine-local-usage';
import { sqliteTextToMs } from './local-day';
import { rangeBoundsMs, type RunInterval } from './run-interval-math';
import { readSourceSpansByProviderSession } from './model-source-recorder';
import { runIntervalRecorder } from './run-interval-recorder';
import { createTokenScanClient, type TokenCachePager, type TokenScanResult } from './token-scan-client';
import { spawnTokenScanWorker } from './token-scan-worker/spawn';
import { TOKEN_LOG_READERS } from './token-readers/registry';
import { sandboxConfigRoot } from '../sessions/sandbox-home';
import { hasPendingOpenCodeUsage, openCodeUsageDays } from './opencode-receipts';
import { configRootsFor, type TokenSession } from './token-scan';
import { requireNativeHome } from '@gugu/session-plugins/agents';

/** `usage_token_file_cache` 的库实现(分页读,逐行写)。 */
const dbTokenCachePager: TokenCachePager = {
  loadPage(afterPath, limit) {
    return db
      .select({
        path: usageTokenFileCache.path,
        size: usageTokenFileCache.size,
        mtimeMs: usageTokenFileCache.mtimeMs,
        data: usageTokenFileCache.data,
      })
      .from(usageTokenFileCache)
      .where(gt(usageTokenFileCache.path, afterPath))
      .orderBy(asc(usageTokenFileCache.path))
      .limit(limit)
      .all();
  },
  save(row) {
    db.insert(usageTokenFileCache)
      .values(row)
      .onConflictDoUpdate({
        target: usageTokenFileCache.path,
        set: {
          size: row.size,
          mtimeMs: row.mtimeMs,
          provider: row.provider,
          providerSessionId: row.providerSessionId,
          data: row.data,
        },
      })
      .run();
  },
};

let tokenScanClient: ReturnType<typeof createTokenScanClient> | null = null;

function getTokenScanClient(): ReturnType<typeof createTokenScanClient> {
  tokenScanClient ??= createTokenScanClient({
    spawn: spawnTokenScanWorker,
    cache: dbTokenCachePager,
    onFileError: (path, error) => log.warn('usage: failed to read a token log file', { path, error }),
    onSaveError: (path, error) =>
      log.warn('usage: failed to persist a token log cache row', { path, error: String(error) }),
  });
  return tokenScanClient;
}

// Only the managed transcript root, and only these two fork identifiers from the session configuration.
function addManagedTranscripts(providerSessions: TokenSession[], rootsByProvider: Record<string, string[]>): void {
  const home = agentHomesHome(process.env);
  const spec = getPlugin('antigravity').capabilities.sessionBundle.configRoot;
  if (!isAbsolute(home) || !spec) return;
  rootsByProvider.antigravity = [join(home, ...agentHomeSegments('antigravity', spec.userPath))];
  const refs = db.select({
    id: sessions.id, native: sessions.providerSessionId, created: sessions.createdAt,
    parent: sql<string | null>`CASE WHEN json_valid(${sessions.config}) THEN json_extract(${sessions.config}, '$.forkedFrom.sessionId') END`,
    source: sql<string | null>`CASE WHEN json_valid(${sessions.config}) THEN json_extract(${sessions.config}, '$.forkFromProviderSessionId') END`,
  }).from(sessions).where(eq(sessions.provider, 'antigravity')).all();
  const ids = new Map(refs.map(row => [row.id, row.native?.trim().toLowerCase()]));
  for (const row of refs) {
    const providerSessionId = ids.get(row.id) ?? '';
    const source = typeof row.source === 'string' ? row.source.trim() : '';
    const parent = source || (row.parent ? ids.get(row.parent) : null);
    providerSessions.push({
      provider: 'antigravity', providerSessionId, sessionId: row.id,
      ...((row.parent || row.source) ? { fork: { parent: parent ?? null, createdMs: sqliteTextToMs(row.created) } } : {}),
    });
  }
}

/**
 * 扫一轮咕咕会话的 token 日志(在 worker 线程里,见 token-scan-worker/protocol.ts),交回已去重、
 * 已按「引擎 × 本地日 × 模型」求和的行。只读咕咕会话的日志:按 sessions.provider_session_id 找文件,
 * 本机其他 CLI 会话一律不碰。
 */
async function scanGuguTokens(startMs: number, endMs: number): Promise<TokenScanResult> {
  const providers = TOKEN_LOG_READERS.map((reader) => reader.provider);
  const providerSessions: TokenSession[] = db
    .select({ id: sessions.id, config: sessions.config, provider: sessions.provider, providerSessionId: sessions.providerSessionId })
    .from(sessions)
    .where(isNotNull(sessions.providerSessionId))
    .all()
    .filter((row): row is typeof row & { provider: string; providerSessionId: string } =>
      row.provider !== null && row.provider !== 'antigravity' && row.providerSessionId !== null && providers.includes(row.provider)
    )
    .map((row) => ({ provider: row.provider, providerSessionId: row.providerSessionId.trim(), ...(row.config?.sandbox ? { root: sandboxConfigRoot(row.id) } : {}) }))
    .filter((row) => row.providerSessionId.length > 0);
  const rootsByProvider: Record<string, string[]> = {};
  for (const reader of TOKEN_LOG_READERS) {
    if (reader.provider === 'antigravity') {
      addManagedTranscripts(providerSessions, rootsByProvider);
      continue;
    }
    const [root, env] = await Promise.all([
      resolveAgentHomeRoot(reader.provider),
      resolveAgentHomeEnv(reader.provider),
    ]);
    rootsByProvider[reader.provider] = configRootsFor(requireNativeHome(reader.provider), { root, env });
  }
  const startedAt = Date.now();
  const sourcesByProviderSession = Object.fromEntries(readSourceSpansByProviderSession());
  const [result, receipts] = await Promise.all([
    getTokenScanClient().scan({ providerSessions, rootsByProvider, sourcesByProviderSession }),
    openCodeUsageDays(startMs, endMs, sourcesByProviderSession),
  ]);
  log.info('usage: token log scan finished', { ...result.stats, ms: Date.now() - startedAt });
  return { ...result, rows: [...result.rows, ...receipts] };
}

/** 与这个日期范围相交的运行区间;还开着的按 now 收。 */
function readIntervals(startMs: number, endMs: number, now: number): RunInterval[] {
  const rows = db
    .select({
      sessionId: sessionRunIntervals.sessionId,
      provider: sessionRunIntervals.provider,
      startedAt: sessionRunIntervals.startedAt,
      endedAt: sessionRunIntervals.endedAt,
    })
    .from(sessionRunIntervals)
    .where(
      and(
        lt(sessionRunIntervals.startedAt, endMs),
        or(isNull(sessionRunIntervals.endedAt), gt(sessionRunIntervals.endedAt, startMs))
      )
    )
    .all();
  return rows.map((row) => ({
    sessionId: row.sessionId,
    engine: row.provider ?? UNKNOWN_ENGINE,
    startMs: row.startedAt,
    endMs: row.endedAt ?? Math.max(row.startedAt, now),
  }));
}

/**
 * `usage.localDaily` 的实现:本机 from..to(含)每天 × 每家引擎的量。
 * 会话数按 sessions.created_at(含已归档;删掉的行已不在库里,不计)。
 */
export async function buildLocalUsageSnapshot(
  request: LocalUsageRequest,
  now: number = Date.now()
): Promise<LocalUsageSnapshot> {
  // 先对一次账:让「此刻在跑」的那几条的区间是新的,而不是停在上一次心跳。
  // 与下面读区间用同一个 now:对账与取数对「此刻」只能有一个说法。
  runIntervalRecorder.reconcile(now);

  const { startMs, endMs } = rangeBoundsMs(request.from, request.to);
  const sessionRows = db
    .select({ provider: sessions.provider, createdAt: sessions.createdAt })
    .from(sessions)
    .all()
    .flatMap((row) => {
      const createdAtMs = sqliteTextToMs(row.createdAt);
      return createdAtMs === null ? [] : [{ engine: row.provider ?? UNKNOWN_ENGINE, createdAtMs }];
    });
  const intervals = readIntervals(startMs, endMs, now);
  const { rows: tokenRows, stats } = await scanGuguTokens(startMs, endMs);

  const snapshot = combineLocalUsage({
    from: request.from,
    to: request.to,
    sessions: sessionRows,
    intervals,
    tokenRows,
  });
  const incomplete = [];
  if (stats.incompleteSnapshots) incomplete.push('antigravity');
  if (hasPendingOpenCodeUsage()) incomplete.push('opencode');
  if (incomplete.length) snapshot.incompleteEngines = incomplete;
  return snapshot;
}
