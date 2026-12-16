import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { db } from '@main/db/client';
import { KV } from '@main/db/kv';
import { sessions } from '@main/db/schema';
import { loginShellEnv } from '@main/utils/userEnv';
import { importError } from '@shared/core/session-import/import-error-code';
import type { CodexTaskScan, CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';
import type { LocalSessionRow } from '@shared/core/session-import/session-import';
import { readCodexTasks, verifyCodexTaskFiles } from './codex-task-process';
import type { CodexFileSelection } from './codex-task-source';

export function homeForTasks() {
  const bundle = pluginRegistry.get('codex')?.capabilities.sessionBundle;
  const home = bundle?.configRoot && resolveAgentHome({ providerId: 'codex', injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
    guguHome: process.env.GUGU_HOME ?? '', osHomeDir: homedir(), sourceEnv: { ...process.env, ...loginShellEnv() } });
  if (!home) throw importError('codex-import-unavailable');
  return home;
}

type Entry = { state: 'copied' | 'prepared' | 'bound'; revision: string; path: string; sessionId?: string };
const ledger = new KV<Record<string, Entry>>('codex-task-import');

// Only publish a new claim after binding. Copying or preparing can fail without replacing the last successful claim.
export function commitCodexImport(row: CodexTaskSourceRow, sessionId: string) {
  return ledger.setOrThrow(row.id, { state: 'bound', path: row.relativePath, revision: row.revision, sessionId });
}

type Source = CodexTaskSourceRow | CodexTaskScan['blocked'][number] | LocalSessionRow;
type Identity = {
  sessionId: string;
  projectId: string;
  currentId: string | null;
  currentState: 'present' | 'missing' | 'unknown';
  blocked?: 'missing-history' | 'invalid-history';
  manualOnly: boolean;
  sourcePresent: boolean;
  imported: boolean;
  conflict?: boolean;
  boundMissingSource?: boolean;
};

const sourceId = (row: Source) => 'providerSessionId' in row ? row.providerSessionId : row.id;
const plainPath = (path: string) => path.replace(/\.jsonl\.zst$/, '.jsonl');

/** History can list two segments of one thread. Read only the candidates with a binding, in one worker per root. */
async function localSegments(sources: Source[], signal: AbortSignal) {
  const groups = new Map<string, CodexFileSelection[]>();
  for (const source of sources) {
    if (!('filePath' in source) || !source.cwd) continue;
    const root = dirname(codexRolloutRoot(source.filePath));
    const files = groups.get(root) ?? [];
    files.push({ filePath: source.filePath, id: source.providerSessionId, title: source.title, cwd: source.cwd });
    groups.set(root, files);
  }
  const rows = new Map<string, CodexTaskSourceRow>();
  for (const [root, files] of groups) {
    const scan = await readCodexTasks(root, signal, { files });
    if (scan.status !== 'ready') throw importError('codex-import-source-unreadable');
    for (const row of scan.rows) rows.set(join(root, row.relativePath), row);
  }
  return rows;
}

function sourceSegment(source: Source, segments: Map<string, CodexTaskSourceRow>) {
  if ('filePath' in source) return segments.get(source.filePath);
  return 'revision' in source ? source : undefined;
}

function managedHistory(managed: CodexTaskScan) {
  if (managed.status !== 'ready') throw importError('codex-import-index-unreadable');
  const issues = new Map(managed.blocked.map(item => [item.id, item.reason]));
  const blocked = (id: string) => {
    const reason = issues.get(id);
    return reason === 'missing-original' ? undefined : reason;
  };
  const present = new Map(managed.rows.map(row => [row.id, row]));
  return (id: string, currentId: string | null, row?: CodexTaskSourceRow) => {
    const original = present.get(id);
    // A missing index row has no path to check. Only ENOENT on an indexed rollout proves it is gone.
    const currentState: Identity['currentState'] = !currentId || issues.get(currentId) === 'missing-original' ? 'missing'
      : present.has(currentId) ? 'present' : 'unknown';
    return {
      currentState,
      blocked: blocked(id) ?? (currentId ? blocked(currentId) : undefined),
      sourcePresent: !!original && (!row || plainPath(row.relativePath) === plainPath(original.relativePath)),
    };
  };
}

type ClaimCheck = { row: CodexTaskSourceRow; identity: Identity };

/** A previous claim can outlive a failed repair. Validate its current bytes, including the effective ancestors. */
async function verifyClaims(root: string, checks: Map<string, ClaimCheck[]>, signal: AbortSignal) {
  for (const [originalRoot, group] of checks) {
    const conflicts = new Set(await verifyCodexTaskFiles(root, group.map(item => item.row), signal, { originalRoot, scope: 'complete' }));
    for (const { row, identity } of group) {
      identity.conflict = conflicts.has(row.id);
      identity.imported = !identity.conflict;
    }
  }
}

/** A binding survives a missing file. Only a matching source segment and a readable current thread hide the original. */
export async function codexImportIdentities<T extends Source>(sources: T[], signal: AbortSignal, sourceRoot?: string) {
  const result = new Map<T, Identity>();
  if (!sources.length) return result;
  const bindings = await db.select({ id: sessions.providerSessionId, sessionId: sessions.id, projectId: sessions.projectId })
    .from(sessions).where(eq(sessions.provider, 'codex'));
  if (!bindings.length) return result;
  const current = new Map(bindings.map(row => [row.id, row]));
  const live = new Map(bindings.map(row => [row.sessionId, row]));
  const journal = await ledger.getAll();
  const ids = new Set<string>();
  const candidates = sources.flatMap(source => {
    const id = sourceId(source);
    const entry = journal[id];
    const prior = entry?.state === 'bound' && entry.sessionId ? live.get(entry.sessionId) : undefined;
    const binding = current.get(id) ?? prior;
    if (!binding) return [];
    ids.add(id);
    if (binding.id) ids.add(binding.id);
    return [{ source, id, binding, claim: prior === binding ? entry : undefined }];
  });
  if (!ids.size) return result;
  const home = homeForTasks();
  const managed = await readCodexTasks(home.configRoot, signal, { ids: [...ids] });
  const history = managedHistory(managed);
  const segments = await localSegments(candidates.map(item => item.source), signal);
  const checks = new Map<string, ClaimCheck[]>();
  for (const { source, id, binding, claim } of candidates) {
    const row = sourceSegment(source, segments);
    const state = history(id, binding.id, row);
    const identity: Identity = {
      sessionId: binding.sessionId, projectId: binding.projectId, currentId: binding.id, ...state,
      manualOnly: state.currentState !== 'present' && binding.id !== id,
      imported: false,
    };
    result.set(source, identity);
    if (!claim || !state.sourcePresent || state.currentState !== 'present') continue;
    if (!row) {
      // A missing source has no segment to offer. Keep an already bound task out of the blocked list.
      identity.boundMissingSource = 'reason' in source && source.reason === 'missing-original';
      continue;
    }
    if (row.id !== id || claim.path !== row.relativePath || claim.revision !== row.revision) continue;
    const root = 'filePath' in source ? dirname(codexRolloutRoot(source.filePath)) : sourceRoot ?? home.userConfigRoot;
    const group = checks.get(root) ?? [];
    group.push({ row, identity });
    checks.set(root, group);
  }
  await verifyClaims(home.configRoot, checks, signal);
  return result;
}
