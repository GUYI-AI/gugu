import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { KeyedMutex } from '@gugu/session-core/lib';
import { agentHomesHome } from '@gugu/session-core/agents/plugins';
import { resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { db } from '@main/db/client';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { KV } from '@main/db/kv';
import { sessions } from '@main/db/schema';
import { loginShellEnv } from '@main/utils/userEnv';
import { importError } from '@shared/core/session-import/import-error-code';
import { codexClaimsChanged, sameRolloutSegment, type CodexTaskScan, type CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';
import type { LocalSessionRow } from '@shared/core/session-import/session-import';
import { readCodexTasks, verifyCodexTaskFiles } from './codex-task-process';
import type { CodexFileSelection, HistorySelection, SelectedRollout } from './codex-task-source';

export function homeForTasks() {
  const bundle = pluginRegistry.get('codex')?.capabilities.sessionBundle;
  const home = bundle?.configRoot && resolveAgentHome({ providerId: 'codex', injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
    guguHome: agentHomesHome(process.env), osHomeDir: homedir(), sourceEnv: { ...process.env, ...loginShellEnv() } });
  if (!home) throw importError('codex-import-unavailable');
  return home;
}

type Entry = { state: 'copied' | 'prepared' | 'bound' | 'verified'; revision: string; path: string; sessionId?: string; files?: SelectedRollout[] };
const writes = new KeyedMutex();
const ledger = new KV<Record<string, Entry>>('codex-task-import');

// A file can move or be compressed without changing its committed binding.
const fileKey = (id: string) => 'files:' + id;
function sameClaim(left: Entry, right?: Entry | null) {
  return !!right && left.sessionId === right.sessionId && left.revision === right.revision && left.path === right.path;
}

export function commitCodexImport(row: CodexTaskSourceRow, sessionId: string, files: SelectedRollout[]) {
  return writes.runExclusive(row.id, async () => {
    const claim = { path: row.relativePath, revision: row.revision, sessionId };
    await ledger.setOrThrow(fileKey(row.id), { ...claim, state: 'verified', files });
    await ledger.setOrThrow(row.id, { ...claim, state: 'bound' });
  });
}

/** A model switch can give the owner a different current thread id. */
export async function boundCodexOriginals(owners: ReadonlySet<string>) {
  const journal = await ledger.getAll();
  return Object.keys(journal).filter(id => {
    const entry = journal[id];
    return entry?.state === 'bound' && !!entry.sessionId && owners.has(entry.sessionId);
  });
}

/** The sessions on a native thread now, and whether the one that claimed it has moved on to another (a route fork). */
export async function codexThreadHolders(id: string) {
  const bindings = await db.select({ id: sessions.providerSessionId, sessionId: sessions.id })
    .from(sessions).where(eq(sessions.provider, 'codex'));
  const claim = await ledger.get(id);
  return {
    on: bindings.filter(row => row.id === id).map(row => row.sessionId),
    moved: claim?.state === 'bound' && bindings.some(row => row.sessionId === claim.sessionId && row.id !== id),
  };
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
  verification: 'available' | 'pending' | 'verified' | 'conflict' | 'failed';
  boundMissingSource?: boolean;
};

const sourceId = (row: Source) => 'providerSessionId' in row ? row.providerSessionId : row.id;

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
      sourcePresent: !!original && (!row || sameRolloutSegment(row.relativePath, original.relativePath)),
      original,
    };
  };
}

type ClaimCheck = { row: CodexTaskSourceRow; identity: Identity; claim: Entry; files: SelectedRollout[] };

function sameFile(left: SelectedRollout, right?: SelectedRollout) {
  return left.relativePath === right?.relativePath && left.stamp === right.stamp && left.source === right.source;
}

function sameFiles(files: SelectedRollout[], previous?: SelectedRollout[]) {
  return files.length === previous?.length && files.every((file, i) => sameFile(file, previous[i]));
}

// A scan can report progress without claiming ownership. Only a matching proof establishes a verified import.
type CheckState = { files: SelectedRollout[]; status: 'pending' | 'conflict' | 'failed' };
const checksByClaim = new Map<string, CheckState>();
const keyOf = ({ row, claim }: ClaimCheck) => JSON.stringify([claim.sessionId, row.id, row.revision]);

function acceptProof(item: ClaimCheck, proof?: SelectedRollout[]) {
  if (!sameFiles(item.files, proof)) return false;
  item.identity.verification = 'verified';
  // Scans can have read the old ledger before this batch wrote its proofs. Reserve its keys until completion.
  if (checksByClaim.get(keyOf(item))?.status !== 'pending') checksByClaim.delete(keyOf(item));
  return true;
}

function remember(item: ClaimCheck, status: CheckState['status']) {
  item.identity.verification = status;
  checksByClaim.set(keyOf(item), { files: item.files, status });
}

const queued = (item: ClaimCheck) => checksByClaim.get(keyOf(item))?.files === item.files && item.identity.verification === 'pending';

async function verifyClaims(root: string, originalRoot: string, group: ClaimCheck[], signal: AbortSignal, background = false) {
  const selected: HistorySelection = {};
  for (const { row, files, claim } of group) {
    selected[row.id] = files.map((file, i) => sameFile(file, claim.files?.[i]) ? file : { relativePath: file.relativePath });
  }
  const answer = await verifyCodexTaskFiles(root, group.map(item => item.row), signal, { originalRoot, scope: 'complete', selected });
  for (const item of group) {
    const { row, claim } = item;
    const verified = answer.selected[row.id];
    await writes.runExclusive(row.id, async () => {
      if (background && !queued(item)) return;
      if (!verified) return remember(item, 'conflict');
      if (!sameClaim(claim, await ledger.get(row.id)) || !sameFiles(item.files, verified)) return remember(item, 'failed');
      await ledger.setOrThrow(fileKey(row.id), { ...claim, state: 'verified', files: verified });
      acceptProof(item, verified);
    });
  }
}

/** A failed batch becomes available for manual retry without releasing unrelated claims. */
function scheduleChecks(root: string, originalRoot: string, queue: ClaimCheck[], signal: AbortSignal) {
  if (!queue.length) return;
  setImmediate(async () => {
    try {
      for (let i = 0; i < queue.length; i += 16) {
        const batch = queue.slice(i, i + 16).filter(queued);
        if (!batch.length) continue;
        try {
          await verifyClaims(root, originalRoot, batch, signal, true);
        } catch (error) {
          if (signal.aborted) return;
          for (const item of batch.filter(queued)) remember(item, 'failed');
          log.warn('[codex-task-import] Background verification failed', { error });
        }
      }
    } finally {
      for (const item of queue) {
        const state = checksByClaim.get(keyOf(item));
        if (state?.status === 'pending' && state.files === item.files) checksByClaim.delete(keyOf(item));
      }
      if (!signal.aborted) events.emit(codexClaimsChanged, undefined);
    }
  });
}

async function refreshClaims(root: string, groups: Map<string, ClaimCheck[]>, signal: AbortSignal, verifyNow: boolean) {
  for (const [originalRoot, group] of groups) {
    const immediate: ClaimCheck[] = [];
    const cold: ClaimCheck[] = [];
    for (const item of group) {
      if (acceptProof(item, item.claim.files)) continue;
      const prior = checksByClaim.get(keyOf(item));
      if (!verifyNow && prior && sameFiles(item.files, prior.files)) {
        item.identity.verification = prior.status;
        if (prior.status === 'failed') item.identity.manualOnly = true;
      } else if (verifyNow || item.claim.files) immediate.push(item);
      else {
        remember(item, 'pending');
        cold.push(item);
      }
    }
    scheduleChecks(root, originalRoot, cold, signal);
    if (immediate.length) await verifyClaims(root, originalRoot, immediate, signal);
  }
}

/** A binding survives a missing file. Only a matching source segment and a readable current thread hide the original. */
export async function codexImportIdentities<T extends Source>(sources: T[], signal: AbortSignal, options: { verify?: false; verifyNow?: true } = {}) {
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
    const proof = journal[fileKey(id)];
    if (entry && proof?.state === 'verified' && sameClaim(entry, proof)) entry.files = proof.files;
    const prior = entry?.state === 'bound' && entry.sessionId ? live.get(entry.sessionId) : undefined;
    const binding = current.get(id) ?? prior;
    if (!binding) return [];
    ids.add(id);
    if (binding.id) ids.add(binding.id);
    return [{ source, id, binding, claim: prior === binding ? entry : undefined }];
  });
  if (!ids.size) return result;
  const home = homeForTasks();
  const [managed, segments] = await Promise.all([
    readCodexTasks(home.configRoot, signal, { ids: [...ids] }),
    localSegments(candidates.map(item => item.source), signal),
  ]);
  const history = managedHistory(managed);
  const checks = new Map<string, ClaimCheck[]>();
  for (const { source, id, binding, claim } of candidates) {
    const row = sourceSegment(source, segments);
    const { original, ...state } = history(id, binding.id, row);
    const identity: Identity = {
      sessionId: binding.sessionId, projectId: binding.projectId, currentId: binding.id, ...state,
      manualOnly: state.currentState !== 'present' && binding.id !== id,
      verification: 'available',
    };
    result.set(source, identity);
    if (!original || !state.sourcePresent) continue;
    const files = original.files.map((file, i) => ({ relativePath: file.relativePath, stamp: file.stamp, source: row?.files[i]?.stamp }));
    if (options.verify === false || !claim || state.currentState !== 'present') continue;
    if (!row) {
      // A missing source has no segment to offer. Keep an already bound task out of the blocked list.
      identity.boundMissingSource = 'reason' in source && source.reason === 'missing-original';
      continue;
    }
    if (row.id !== id || claim.path !== row.relativePath || claim.revision !== row.revision) continue;
    const root = 'filePath' in source ? dirname(codexRolloutRoot(source.filePath)) : home.userConfigRoot;
    const group = checks.get(root) ?? [];
    group.push({ row, identity, claim, files });
    checks.set(root, group);
  }
  await refreshClaims(home.configRoot, checks, signal, !!options.verifyNow);
  return result;
}
