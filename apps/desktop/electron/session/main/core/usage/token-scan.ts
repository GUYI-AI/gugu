import { join } from 'node:path';
import { homedir } from 'node:os';
import { packParsedLogFile, unpackParsedLogFile, type ParsedLogFile } from './token-log-file';
import type { CachedRecord, TokenEntry, TokenLogReader } from './token-readers/types';
import { recentTokenRefreshFrom } from './token-cache-version';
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
  nativeHome: Pick<NativeHome, 'envVar' | 'userPath' | 'osHome'>,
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
  files: Map<string, CachedRecord>;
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
  readers: readonly TokenLogReader[];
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
    const wanted = options.providerSessions.filter((s) => s.provider === reader.provider);
    if (wanted.length === 0) continue;
    const located = [...await reader.locate(options.rootsByProvider[reader.provider] ?? [], new Set(wanted.filter((s) => !s.root).map((s) => s.providerSessionId)))];
    for (const { root, providerSessionId } of wanted) if (root) located.push(...await reader.locate([root], new Set([providerSessionId])));
    const files = new Map<string, string[]>();
    for (const [providerSessionId, paths] of located) {
      for (const path of paths) files.set(path, [...files.get(path) ?? [], providerSessionId]);
    }
    stats.files += files.size;
    const parsedFiles = new Map<string, ParsedLogFile>();

    await mapWithConcurrency([...files], 4, async ([path, providerSessionIds]) => {
      const known = memory.files.get(path);
      try {
        const file = await reader.read(path, known, { providerSessionIds, refreshSinceMs, stats });
        if (file === known) stats.cacheHits += 1;
        else {
          memory.files.set(path, file);
          options.onSave({ path, providerSessionId: providerSessionIds.length === 1 ? providerSessionIds[0] : '', provider: reader.provider, size: file.size,
            mtimeMs: file.mtimeMs, data: packParsedLogFile(file.parsed) });
        }
        parsedFiles.set(path, file.parsed);
      } catch (error) {
        // 读不到(被占用 / 没权限 / 正在改写)不等于没有用量:沿用上次读出的,响亮记一笔。
        if (known) parsedFiles.set(path, known.parsed);
        options.onFileError?.(path, error);
      }
    });
    const canonical = reader.canonicalize?.([...parsedFiles].map(([path, parsed]) => ({ path, parsed })));
    for (const [path, [providerSessionId]] of files) {
      const parsed = parsedFiles.get(path);
      if (!parsed) continue;
      for (const entry of canonical?.get(path) ?? parsed.entries) {
        entries.push({ ...entry, provider: reader.provider, providerSessionId: entry.session ?? providerSessionId });
      }
    }
  }
  return { entries, stats };
}
