import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  packParsedLogFile,
  parseLogFile,
  unpackParsedLogFile,
  type ParsedLogFile,
} from './token-log-file';
import type { SnapshotReader, TokenEntry, TokenLogReader } from './token-readers/types';
import { recentTokenRefreshFrom, TOKEN_CACHE_VERSION } from './token-cache-version';
import { antigravityForkOffsets } from './token-readers/antigravity';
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
type ParsedFileMemory = {
  files: Map<string, { size: number; mtimeMs: number; parsed: ParsedLogFile }>;
};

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
    const providerSessionIds = new Set(
      options.providerSessions.filter((s) => s.provider === reader.provider).map((s) => s.providerSessionId)
    );
    if (providerSessionIds.size === 0) continue;
    const roots = options.rootsByProvider[reader.provider] ?? [];
    const located = await reader.locate(roots, providerSessionIds);
    const files: Array<{ path: string; providerSessionId: string }> = [];
    for (const [providerSessionId, paths] of located) {
      for (const path of paths) files.push({ path, providerSessionId });
    }
    stats.files += files.length;
    const parsedFiles = new Map<string, ParsedLogFile>();

    await mapWithConcurrency(files, 4, async ({ path, providerSessionId }) => {
      try {
        const info = await stat(path);
        const size = info.size;
        const mtimeMs = 'readSnapshot' in reader ? info.mtimeMs : Math.floor(info.mtimeMs);
        const known = memory.files.get(path);
        const changed = !known || known.size !== size || known.mtimeMs !== mtimeMs;
        const upgrade = known?.parsed.v !== TOKEN_CACHE_VERSION
          && !!known && (changed || known.parsed.entries.some((entry) => entry.ts >= refreshSinceMs));

        let parsed: ParsedLogFile;
        if (known && !changed && !upgrade) {
          stats.cacheHits += 1;
          parsed = known.parsed;
        } else {
          const resume = !('readSnapshot' in reader) && !upgrade && known && known.parsed.offset <= size ? known.parsed : undefined;
          if (resume) stats.resumed += 1;
          else stats.fullParses += 1;
          stats.bytesRead += size - (resume?.offset ?? 0);
          parsed = 'readSnapshot' in reader
            ? await reader.readSnapshot(path, providerSessionId)
            : await parseLogFile(path, reader, resume, { providerSessionId, refreshSinceMs });
          if (upgrade) {
            parsed.entries = [
              ...known.parsed.entries.filter((entry) => entry.ts < refreshSinceMs),
              ...parsed.entries.filter((entry) => entry.ts >= refreshSinceMs),
            ];
          }
          memory.files.set(path, { size, mtimeMs, parsed });
          options.onSave({
            path,
            size,
            mtimeMs,
            provider: reader.provider,
            providerSessionId,
            data: packParsedLogFile(parsed),
          });
        }
        parsedFiles.set(path, parsed);
      } catch (error) {
        // An in-flight rewrite cannot erase the last complete snapshot on the next device sync.
        const previous = memory.files.get(path);
        if ('readSnapshot' in reader && previous) parsedFiles.set(path, previous.parsed);
        // 一份文件读不了(刚被删 / 没权限)不该让整页用量打不开:这一份的 token 缺席,响亮记一笔。
        options.onFileError?.(path, error);
      }
    });
    const forkEntries = reader.provider === 'codex'
      ? canonicalizeCodexForks([...parsedFiles].map(([path, parsed]) => ({ path, parsed }))) : undefined;
    const offsets = reader.provider === 'antigravity'
      ? antigravityForkOffsets(options.providerSessions, files, parsedFiles) : undefined;
    for (const { path, providerSessionId } of files) {
      const parsed = parsedFiles.get(path);
      if (!parsed) continue;
      const start = offsets?.get(providerSessionId) ?? 0;
      const items = forkEntries?.get(path) ?? parsed.entries;
      for (let i = start; i < items.length; i++) {
        const entry = items[i]!;
        entries.push({ ...entry, provider: reader.provider, providerSessionId });
      }
    }
  }
  return { entries, stats };
}
