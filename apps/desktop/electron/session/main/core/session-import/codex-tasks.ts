import { anySignal } from '@gugu/core/shared/anySignal';
import { codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';
import { basename, dirname, join } from 'node:path';
import {
  appendAgentHomeHistory, ensureAgentHome, planAgentHomeHistory,
} from '@gugu/session-core/agents/plugins/helpers';
import { appShutdownSignal } from '@main/app/app-shutdown';
import { resolveAgentHomeRoot } from '@main/core/agents/agent-home';
import { prepareManagedCodexHistory } from '@main/core/agents/managed-codex-history';
import { log } from '@main/lib/logger';
import { importError, importErrorMessage, parseImportError } from '@shared/core/session-import/import-error-code';
import type { CodexTaskScan, CodexTaskImportResult, CodexTaskSourceRow, ImportCodexTaskParams } from '@shared/core/session-import/codex-tasks';
import { homeForTasks, codexImportIdentities, codexThreadHolders } from './codex-import-identity';
import { bindLocalSession } from './bind-local-session';
import { sessionLife } from '@main/core/sessions/session-life';
import { sessionEngine } from '@main/core/sessions/session-process';
import type { ImportLocalSessionParams, LocalSessionPreview } from '@shared/core/session-import/session-import';
import type { CodexTaskSelection, HistorySelection, SelectedRollout } from './codex-task-source';
import type { BirthGroup } from '@shared/core/sessions/create-session';
import { readCodexTasks, verifyCodexTaskFiles } from './codex-task-process';

let running: AbortController | undefined;
let preparation: { phase: 'copying' | 'history' | 'binding'; startedAt: number } | null = null;
let scanning: Promise<CodexTaskScan> | undefined;

async function withoutImported(scan: CodexTaskScan): Promise<CodexTaskScan> {
  const identities = await codexImportIdentities([...scan.rows, ...scan.blocked], appShutdownSignal);
  const blocked = scan.blocked.filter(row => !identities.get(row)?.boundMissingSource);
  const rows: CodexTaskSourceRow[] = [];
  let pending = 0;
  for (const row of scan.rows) {
    const binding = identities.get(row);
    if (binding?.verification === 'pending') { pending++; continue; }
    if (binding?.verification === 'verified') continue;
    if (binding?.blocked) blocked.push({ id: row.id, title: row.title, reason: binding.blocked });
    else rows.push(binding?.manualOnly ? { ...row, manualOnly: true } : row);
  }
  return { ...scan, rows, blocked, pending };
}

export function scanCodexTaskImport() {
  return scanning ??= readCodexTasks(homeForTasks().userConfigRoot, appShutdownSignal).then(withoutImported).finally(() => { scanning = undefined; });
}
export function codexTaskImportProgress() { return preparation; }
export function cancelCodexTaskImport() { running?.abort(); }

async function prepareHistory(
  home: ReturnType<typeof homeForTasks>, selected: CodexTaskSourceRow[], signal: AbortSignal,
  single?: CodexTaskSelection,
) {
  await ensureAgentHome(home);
  const { destinations: plan, running } = await copyHistory(home, selected, signal, single);
  const eligible = selected.filter(row => plan[row.id]);
  if (!eligible.length) return { files: plan, running };
  const verified = await verifyCodexTaskFiles(home.configRoot, eligible, signal, {
    originalRoot: home.userConfigRoot, scope: 'complete', selected: plan,
  });
  const ready = Object.entries(verified.selected).map(([id, files]) => ({ id, path: join(home.configRoot, files[0].relativePath) }));
  if (ready.length) {
    if (!single) preparation = { phase: 'history', startedAt: Date.now() };
    await prepareManagedCodexHistory(home, signal, undefined, ready);
  }
  return { files: verified.selected, running };
}

async function engineRunning(sessionId: string) {
  return sessionLife().running().some(run => run.sessionId === sessionId) || await sessionEngine(sessionId) !== 'gone';
}

async function copyHistory(
  home: ReturnType<typeof homeForTasks>, selected: CodexTaskSourceRow[], signal: AbortSignal,
  single?: CodexTaskSelection,
) {
  const ownership = new Map(selected.map(row => [row.relativePath, { id: row.id, primary: true }]));
  selected.forEach(row => row.files.forEach(({ relativePath }) => {
    if (!ownership.has(relativePath)) ownership.set(relativePath, { id: row.id, primary: false });
  }));
  // Use the same planner with the source-validated complete lineage as each session's bundle.
  const selectedHome = { ...home, upgradeHistory: [...ownership.keys()], historySession: (path: string) => {
    const owner = ownership.get(path);
    return owner ? { ...owner, ...(path.endsWith('.jsonl') && { appendOnly: true as const }) } : null;
  } };
  const sessionIds = new Set(selected.map(row => row.id));
  const plan = await planAgentHomeHistory(selectedHome, Number.MAX_SAFE_INTEGER, { sessionIds, includeShared: false });
  if (plan.issues.length || [...ownership.keys()].some(path => !plan.paths.includes(path))) throw importError('codex-import-source-changed');
  if (!single) preparation = { phase: 'copying', startedAt: Date.now() };
  const destinations: HistorySelection = {};
  /** Threads whose copy stays behind for now, because an engine has them open. */
  const running = new Set<string>();
  await appendAgentHomeHistory(selectedHome, plan.paths, {
    signal, extend: true,
    // A thread whose session moved on to another one (a route fork) is left as it is.
    mayExtend: async threadId => {
      const { on, moved } = await codexThreadHolders(threadId);
      if (moved) return false;
      for (const sessionId of on) {
        if (await engineRunning(sessionId)) { running.add(threadId); return false; }
      }
      return true;
    },
    validate: async root => {
      await verifyCodexTaskFiles(root, selected, signal);
      const latest = await readCodexTasks(home.userConfigRoot, signal, single);
      const revisions = new Map(latest.rows.map(row => [row.id, row.revision]));
      if (latest.status !== 'ready' || selected.some(row => revisions.get(row.id) !== row.revision)) throw importError('codex-import-copy-changed');

      // Preserve a selected file even if its physical location differs from the external one.
      const checked = await verifyCodexTaskFiles(home.configRoot, selected, signal, { originalRoot: home.userConfigRoot, scope: 'plan' });
      Object.assign(destinations, checked.selected);
      return new Set(Object.values(destinations).flat().filter(file => !file.stamp).map(file => file.relativePath));
    },
  });
  return { destinations, running };
}

async function bindPrepared(row: CodexTaskSourceRow, files: SelectedRollout[], configRoot: string, signal: AbortSignal,
  sessionView: ImportLocalSessionParams['sessionView'], behind: boolean, birthGroup?: BirthGroup, automatic = false, preview?: LocalSessionPreview) {
  signal.throwIfAborted();
  const fallback = !row.named && preview?.titleFromMessage && (!row.title.trim()
    || row.title.startsWith('Side conversation boundary. Everything before this boundary is inherited')
    || row.title.replace(/\s+/g, ' ').trim().startsWith(preview.title.replace(/…$/, '')));
  const meta = { providerSessionId: row.id, title: fallback ? preview.title : row.title, cwd: row.cwd };
  const verified = fallback ? { ...meta, titleFromMessage: true } : meta;
  const filePath = join(configRoot, files[0].relativePath);
  return bindLocalSession({ ...meta, engine: 'codex', filePath, sessionView, ...(birthGroup && { birthGroup }) }, verified,
    { row, files, signal, automatic, behind });
}

/** The host preview has checked the file against the native scan roots. Never use the caller's id or cwd. */
export async function importCodexSession(params: ImportLocalSessionParams, preview: LocalSessionPreview) {
  if (!preview.providerSessionId) throw importError('session-no-id');
  if (!preview.cwd?.trim()) throw importError('session-no-cwd');
  const signal = appShutdownSignal;
  const source = dirname(codexRolloutRoot(params.filePath));
  const home = { ...homeForTasks(), userConfigRoot: source };
  const single = { id: preview.providerSessionId, cwd: preview.cwd, title: preview.title, filePath: params.filePath };
  try {
    await resolveAgentHomeRoot('codex');
    const scan = await readCodexTasks(source, signal, single);
    if (scan.status !== 'ready') throw importError('codex-import-index-unreadable');
    const row = scan.rows[0];
    if (!row) throw importError(scan.blocked.length ? 'codex-import-source-changed' : 'codex-import-not-indexed');
    const { files: verified, running } = await prepareHistory(home, [row], signal, single);
    if (!verified[row.id]) throw importError('codex-import-history-conflict', basename(row.relativePath));
    return bindPrepared(row, verified[row.id], home.configRoot, signal, params.sessionView, running.has(row.id), params.birthGroup, false, preview);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && parseImportError(error.message)) throw error;
    log.warn('[codex-task-import] Import failed', { error, sourceRoot: source });
    throw importError('codex-import-task-failed', basename(params.filePath));
  }
}

async function bindTask(row: CodexTaskSourceRow, files: SelectedRollout[], configRoot: string, sourceRoot: string, signal: AbortSignal, behind: boolean, birthGroup: BirthGroup | undefined, automatic: boolean): Promise<CodexTaskImportResult['items'][number]> {
  try {
    const binding = await bindPrepared(row, files, configRoot, signal, 'general', behind, birthGroup, automatic);
    return { id: row.id, status: 'imported', projectId: binding.projectId, sessionId: binding.sessionId };
  } catch (error) {
    signal.throwIfAborted();
    log.warn('[codex-task-import] Task binding failed', { error, sourceRoot, filePath: join(configRoot, files[0].relativePath), sessionId: row.id });
    const known = error instanceof Error && parseImportError(error.message);
    return { id: row.id, status: 'failed', message: known ? error.message
      : importErrorMessage('codex-import-task-failed', basename(row.relativePath)) };
  }
}
function historyConflict(row: CodexTaskSourceRow) {
  return { id: row.id, status: 'failed' as const, message: importErrorMessage('codex-import-history-conflict', basename(row.relativePath)) };
}

/** Only source IDs/revisions cross RPC; paths/cwd/native IDs are reread by the host. */
export async function importCodexTasks(params: readonly ImportCodexTaskParams[], birthGroup?: BirthGroup): Promise<CodexTaskImportResult> {
  if (running) throw importError('codex-import-busy');
  if (!Array.isArray(params) || params.some((item: ImportCodexTaskParams | null | undefined) => !item || typeof item.id !== 'string' || typeof item.revision !== 'string' || (item.automatic !== undefined && item.automatic !== true))) throw importError('codex-import-selection-required');
  running = new AbortController();
  const signal = anySignal([running.signal, appShutdownSignal]);
  const result: CodexTaskImportResult = { items: [] };
  let sourceRoot: string | undefined;
  try {
    const home = homeForTasks();
    sourceRoot = home.userConfigRoot;
    // Finish an existing automatic upgrade before appending; never swap a live home for manual import.
    await resolveAgentHomeRoot('codex');
    signal.throwIfAborted();
    const scan = await readCodexTasks(home.userConfigRoot, signal);
    if (scan.status !== 'ready') throw importError('codex-import-index-unreadable');
    const available = new Map(scan.rows.map(row => [row.id, row]));
    const selected: CodexTaskSourceRow[] = [];
    const requests = new Map(params.map((item: ImportCodexTaskParams) => [item.id, item]));
    const identities = await codexImportIdentities(scan.rows.filter(row => requests.has(row.id)), signal, { verifyNow: true });
    for (const request of requests.values()) {
      const row = available.get(request.id);
      if (!row) { result.items.push({ id: request.id, status: 'missing' }); continue; }
      if (row.revision !== request.revision) { result.items.push({ id: request.id, status: 'changed' }); continue; }
      const existing = identities.get(row);
      if (existing?.verification === 'verified') result.items.push({ id: row.id, status: 'existing', sessionId: existing.sessionId, projectId: existing.projectId });
      else if (existing?.blocked) result.items.push(historyConflict(row));
      else if (request.automatic && existing?.manualOnly) {
        result.items.push({ id: row.id, status: 'missing' });
      } else selected.push(row);
    }
    if (!selected.length) return result;
    const { files: verified, running: open } = await prepareHistory(home, selected, signal);
    preparation = { phase: 'binding', startedAt: Date.now() };
    for (const row of selected) {
      result.items.push(!verified[row.id] ? historyConflict(row)
        : await bindTask(row, verified[row.id], home.configRoot, sourceRoot, signal, open.has(row.id), birthGroup, !!requests.get(row.id)?.automatic));
    }
    return result;
  } catch (error) {
    signal.throwIfAborted();
    log.warn('[codex-task-import] Import failed', { error, sourceRoot });
    throw error instanceof Error && parseImportError(error.message) ? error : importError('codex-import-task-failed');
  } finally { running = undefined; preparation = null; }
}
