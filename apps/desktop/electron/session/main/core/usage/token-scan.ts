import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  packParsedLogFile,
  parseLogFile,
  unpackParsedLogFile,
  type ParsedLogFile,
} from './token-log-file';
import type { LocatedLog, SnapshotReader, TokenEntry, TokenLogReader } from './token-readers/types';
import { recentTokenRefreshFrom, TOKEN_CACHE_VERSION } from './token-cache-version';
import { antigravityForkEntries } from './token-readers/antigravity';
import { canonicalizeCodexForks } from './token-forks';
import type { NativeHome } from '@gugu/session-core/agents/plugins';
import { nativeHomeRoots } from '@gugu/session-core/agents/plugins/helpers';
import { mapWithConcurrency } from '@gugu/session-plugins/integrations';

export type CachedLogFileRow = { path: string; size: number; mtimeMs: number; data: string };

/** 一份要写回 `usage_token_file_cache` 的行(解析发生在 worker 里,落库由主进程做)。 */
export type CachedLogFileSave = CachedLogFileRow & { provider: string; providerSessionId: string };

export type TokenSession = {
  provider: string;
  providerSessionId: string;
  /** A sandboxed session's own config folder, the only place its log is looked for. */
  root?: string;
  sessionId?: string;
  fork?: { parent: string | null; createdMs: number | null };
};

export type ProviderTokenEntry = TokenEntry & { provider: string; providerSessionId: string };

export type TokenScanStats = {
  files: number;
  /** size 与 mtime 都没变,直接用缓存。 */
  cacheHits: number;
  /** 文件变长了,从上次的偏移接着读。 */
  resumed: number;
  /** 整份读(第一次见到 / 文件变短 / 缓存认不出)。 */
  fullParses: number;
  bytesRead: number;
  /** 托管快照缺失或正在重写,不能据此撤销已同步的历史计数。 */
  incompleteSnapshots?: boolean;
};

/**
 * 这一家的配置根有哪几处:咕咕给它的影子 home 注入的覆盖,再接上插件 `nativeHome` 的候选
 * (用户自己环境里的覆盖、home 下的默认目录)。**全都扫** —— 改过配置目录的机器上默认目录里往往还留着旧会话。
 */
export function configRootsFor(
  nativeHome: NativeHome,
  agentHome: { root: string; env: Record<string, string> }
): string[] {
  const processEnv = process.env;
  // `root` is the home Gugu runs this harness with (its shadow home when managed), laid out as is: it is not the
  // person's OS home, so it does not go through the harness's home rule (`nativeHomeRoots`).
  const roots = [
    agentHome.env[nativeHome.envVar],
    ...(agentHome.root
      ? [processEnv[nativeHome.envVar]?.trim(), join(agentHome.root, nativeHome.userPath)]
      : nativeHomeRoots(nativeHome, processEnv, homedir())),
  ].filter((root): root is string => typeof root === 'string' && root.trim().length > 0);
  return [...new Set(roots)];
}

/**
 * 解析结果的内存层。库缓存(`usage_token_file_cache`,单机实测约 11 MB JSON)只在它的生命期里灌入一次
 * ({@link hydrateParsedFileMemory}),之后每次扫描只 stat 文件、命中就直接用已解析的条目。
 */
type ParsedFileMemory = { files: Map<string, CachedFile> };

type CachedFile = { size: number; mtimeMs: number; parsed: ParsedLogFile };

/**
 * 重写型日志以完整步骤为单位修订。残尾前的新步骤可以入账,缺字段的旧步骤保留最近一次完整值。
 * 只有完整导出才能撤掉旧步骤。第一次看见缩短时保留旧的文件属性,把待确认版本随解析状态落库。
 */
function reconcileSnapshot(known: CachedFile | undefined, next: CachedFile): CachedFile {
  if (!known?.parsed.entries.length) return next;
  if (known.parsed.state?.forkBoundary) {
    next.parsed.state = { ...next.parsed.state, forkBoundary: known.parsed.state.forkBoundary };
  }
  const { entries, state } = next.parsed;
  const missing = new Set(Array.isArray(state?.missing) ? state.missing : []);
  const old = known.parsed.entries;
  const present = new Set(entries.map(e => e.key));
  const index = (e: TokenEntry) => Number(e.key.slice(e.key.lastIndexOf(':') + 1));
  const removed = old.filter(e => !present.has(e.key));
  if (!removed.length) return next;
  if (state?.partial || !entries.length || state?.invalidCounters || removed.some(e => missing.has(index(e)))) {
    next.parsed.entries = [...entries, ...removed].sort((a, b) => index(a) - index(b));
    next.parsed.state = { ...state, partial: true };
    return next;
  }
  const stamp = [state?.file, next.size, next.mtimeMs, state?.ctimeMs, state?.alternateStamp].join(':');
  const modified = Math.max(next.mtimeMs, Number(state?.alternateMtimeMs ?? 0));
  // 连续点击刷新可能两次都撞在整行边界。给文件留一个静止期再接受缩短。
  if (known.parsed.state?.pendingShrink === stamp && Date.now() - modified >= 30_000) return next;
  return { ...known, parsed: { ...known.parsed, state: { ...known.parsed.state, pendingShrink: stamp } } };
}

async function locateLogs(reader: TokenLogReader, sessions: readonly TokenSession[], roots: readonly string[]): Promise<LocatedLog[]> {
  const files: LocatedLog[] = [];
  const shared = sessions.filter(s => !s.root).map(s => s.providerSessionId);
  const located = shared.length ? [...await reader.locate(roots, new Set(shared))] : [];
  for (const { root, providerSessionId } of sessions) {
    if (root) located.push(...await reader.locate([root], new Set([providerSessionId])));
  }
  for (const [providerSessionId, paths] of located) {
    for (const path of paths) files.push({ path, providerSessionId });
  }
  return files;
}

async function locateSnapshots(reader: SnapshotReader, sessions: TokenSession[], roots: readonly string[],
  memory: ParsedFileMemory, stats: TokenScanStats): Promise<LocatedLog[]> {
  const files: LocatedLog[] = [];
  const ids = new Map(sessions.map(s => [s.providerSessionId.trim().toLowerCase(), s.sessionId]));
  ids.delete('');
  const located = await reader.locateSnapshots(roots, new Set(ids.keys()));
  for (const file of located) files.push({ ...file, owner: ids.get(file.providerSessionId) });
  if (located.length < ids.size) stats.incompleteSnapshots = true;
  // 解绑或重绑后只读同一配置根下、仍归属活跃咕咕会话的旧缓存。未启动的会话没有旧计数。
  const owners = new Map(sessions.map(s => [s.sessionId, s]));
  for (const [path, cached] of memory.files) {
    const { owner, scope, root } = cached.parsed.state ?? {};
    if (typeof owner !== 'string' || typeof scope !== 'string' || root !== roots[0] || ids.has(scope)) continue;
    const session = owners.get(owner);
    if (!session) continue;
    files.push({ path, cachePath: path, providerSessionId: scope, owner, cacheOnly: 'detached' });
    sessions.push({ ...session, providerSessionId: scope });
  }
  return files;
}

function canReuseSnapshot(parsed: ParsedLogFile, file: LocatedLog): boolean {
  const state = parsed.state;
  return !file.alternate && !state?.alternate && state?.file === file.path
    && state.owner === file.owner && !state.pendingShrink && typeof state.invalidCounters === 'boolean';
}

function incompleteSnapshot({ state }: ParsedLogFile): boolean {
  // 未完成步骤只参与分叉判定。没有完整计数的旧缓存仍须保守处理。
  const invalid = state?.invalidCounters ?? (Array.isArray(state?.missing) && state.missing.length > 0);
  return !!state?.partial || !!state?.pendingShrink || !!invalid;
}

/** 追加日志可从旧偏移继续,重写型快照必须整份重读。 */
function readPlan(
  known: CachedFile | undefined, info: { size: number; mtimeMs: number; ctimeMs: number },
  snapshot: boolean, refreshSinceMs: number
) {
  const mtimeMs = snapshot ? info.mtimeMs : Math.floor(info.mtimeMs);
  const changed = !known || known.size !== info.size || known.mtimeMs !== mtimeMs
    || (snapshot && known.parsed.state?.ctimeMs !== info.ctimeMs);
  const upgrade = !!known && known.parsed.v !== TOKEN_CACHE_VERSION
    && (changed || known.parsed.entries.some(entry => entry.ts >= refreshSinceMs));
  const resume = !snapshot && !upgrade && known && known.parsed.offset <= info.size ? known.parsed : undefined;
  return { mtimeMs, changed, upgrade, resume };
}

async function readChangedFile(options: {
  reader: TokenLogReader | SnapshotReader;
  file: LocatedLog;
  root: string | undefined;
  known: CachedFile | undefined;
  size: number;
  plan: ReturnType<typeof readPlan>;
  refreshSinceMs: number;
  stats: TokenScanStats;
}): Promise<CachedFile> {
  const { reader, file, root, known, size, plan, refreshSinceMs, stats } = options;
  const { path, providerSessionId, owner, alternate } = file;
  const { mtimeMs, resume, upgrade } = plan;
  if (resume) stats.resumed += 1;
  else stats.fullParses += 1;
  stats.bytesRead += size - (resume?.offset ?? 0);
  if ('readSnapshot' in reader) {
    const parsed = await reader.readSnapshot(path, providerSessionId, alternate);
    parsed.state = { ...parsed.state, owner, scope: providerSessionId, root, file: path, alternate };
    return reconcileSnapshot(known, { size, mtimeMs, parsed });
  }
  const parsed = await parseLogFile(path, reader, resume, { providerSessionId, refreshSinceMs });
  if (known && upgrade) {
    parsed.entries = [
      ...known.parsed.entries.filter(entry => entry.ts < refreshSinceMs),
      ...parsed.entries.filter(entry => entry.ts >= refreshSinceMs),
    ];
  }
  return { size, mtimeMs, parsed };
}

export function createParsedFileMemory(): ParsedFileMemory {
  return { files: new Map() };
}

/** 把库缓存的行灌进内存层;认不出的行(老版本 / 截断)跳过,对应文件下次整份重读。 */
export function hydrateParsedFileMemory(memory: ParsedFileMemory, rows: readonly CachedLogFileRow[]): void {
  for (const row of rows) {
    const parsed = unpackParsedLogFile(row.data);
    if (parsed) memory.files.set(row.path, { size: row.size, mtimeMs: row.mtimeMs, parsed });
  }
}

/**
 * 找出这些会话的日志文件,读出全部用量条目。没变的文件用内存层,变长的接着读,
 * 新解析的经 `onSave` 交出去落库。返回的条目**未去重**(去重是全局的,见 token-fold.ts)。
 */
export async function collectTokenEntries(options: {
  providerSessions: readonly TokenSession[];
  readers: readonly (TokenLogReader | SnapshotReader)[];
  rootsByProvider: Readonly<Record<string, readonly string[]>>;
  memory: ParsedFileMemory;
  onSave: (row: CachedLogFileSave) => void;
  onFileError?: (path: string, error: unknown) => void;
  /** Upgrade only this recent interval; older cache entries retain their previous counting rule. */
  refreshSinceMs?: number;
}): Promise<{ entries: ProviderTokenEntry[]; stats: TokenScanStats }> {
  const stats: TokenScanStats = { files: 0, cacheHits: 0, resumed: 0, fullParses: 0, bytesRead: 0 };
  const { memory } = options;
  const entries: ProviderTokenEntry[] = [];
  const refreshSinceMs = options.refreshSinceMs ?? recentTokenRefreshFrom();

  for (const reader of options.readers) {
    const sessions = options.providerSessions.filter(s => s.provider === reader.provider);
    if (!sessions.length) continue;
    const roots = options.rootsByProvider[reader.provider] ?? [];
    const files = 'readSnapshot' in reader
      ? await locateSnapshots(reader, sessions, roots, memory, stats)
      : await locateLogs(reader, sessions, roots);
    stats.files += files.length;
    const parsedFiles = new Map<string, ParsedLogFile>();
    const changedSnapshots = new Set<string>();
    const save = (path: string, providerSessionId: string, file: CachedFile) => {
      options.onSave({ path, providerSessionId, provider: reader.provider, size: file.size,
        mtimeMs: file.mtimeMs, data: packParsedLogFile(file.parsed) });
    };

    await mapWithConcurrency(files, 4, async file => {
      const { path, providerSessionId, cacheOnly, cachePath = path, owner } = file;
      const cached = memory.files.get(cachePath);
      const known = !('readSnapshot' in reader) || cached?.parsed.state?.owner === owner ? cached : undefined;
      if (cacheOnly) {
        if (known) parsedFiles.set(path, known.parsed);
        if (!known || cacheOnly === 'missing' || incompleteSnapshot(known.parsed)) stats.incompleteSnapshots = true;
        return;
      }
      try {
        const info = await stat(path);
        const size = info.size;
        const snapshot = 'readSnapshot' in reader;
        const plan = readPlan(known, info, snapshot, refreshSinceMs);

        let parsed: ParsedLogFile;
        if (known && !plan.changed && !plan.upgrade && (!snapshot || canReuseSnapshot(known.parsed, file))) {
          stats.cacheHits += 1;
          parsed = known.parsed;
        } else {
          const updated = await readChangedFile({ reader, file, root: roots[0], known, size, plan, refreshSinceMs, stats });
          parsed = updated.parsed;
          memory.files.set(cachePath, updated);
          if (snapshot) changedSnapshots.add(path);
          else save(cachePath, providerSessionId, updated);
        }
        if (snapshot && incompleteSnapshot(parsed)) stats.incompleteSnapshots = true;
        parsedFiles.set(path, parsed);
      } catch (error) {
        // An in-flight rewrite cannot erase the last complete snapshot on the next device sync.
        if ('readSnapshot' in reader) {
          if (known) parsedFiles.set(path, known.parsed);
          stats.incompleteSnapshots = true;
        }
        // 一份文件读不了(刚被删 / 没权限)不该让整页用量打不开:这一份的 token 缺席,响亮记一笔。
        options.onFileError?.(path, error);
      }
    });
    let forkEntries: Map<string, readonly TokenEntry[]> | undefined;
    if (reader.provider === 'codex') {
      forkEntries = canonicalizeCodexForks([...parsedFiles].map(([path, parsed]) => ({ path, parsed })));
    } else if (reader.provider === 'antigravity') {
      forkEntries = antigravityForkEntries(sessions, files, parsedFiles, changedSnapshots);
    }
    for (const { path, providerSessionId, owner, cachePath } of files) {
      if (cachePath && changedSnapshots.has(path)) {
        const cached = memory.files.get(cachePath);
        if (cached) save(cachePath, providerSessionId, cached);
      }
      const parsed = parsedFiles.get(path);
      if (!parsed) continue;
      for (const entry of forkEntries?.get(path) ?? parsed.entries) {
        entries.push({ ...entry, provider: reader.provider, providerSessionId: owner ?? providerSessionId });
      }
    }
  }
  return { entries, stats };
}
