import { anySignal } from '@gugu/core/shared/anySignal';
import { homedir } from 'node:os';
import { codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';
import { basename, dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import {
  appendAgentHomeHistory, ensureAgentHome, planAgentHomeHistory, resolveAgentHome,
} from '@gugu/session-core/agents/plugins/helpers';
import { appScope } from '@main/app/app-scope';
import { resolveAgentHomeRoot } from '@main/core/agents/agent-home';
import { prepareManagedCodexHistory } from '@main/core/agents/managed-codex-history';
import { db } from '@main/db/client';
import { KV } from '@main/db/kv';
import { sessions } from '@main/db/schema';
import { loginShellEnv } from '@main/utils/userEnv';
import { log } from '@main/lib/logger';
import { importError, importErrorMessage, parseImportError } from '@shared/core/session-import/import-error-code';
import type { CodexTaskScan, CodexTaskImportResult, CodexTaskSourceRow, ImportCodexTaskParams } from '@shared/core/session-import/codex-tasks';
import { bindLocalSession } from './bind-local-session';
import type { ImportLocalSessionParams, LocalSessionPreview } from '@shared/core/session-import/session-import';
import type { CodexTaskSelection } from './codex-task-source';
import type { BirthGroup } from '@shared/core/sessions/create-session';
import { readCodexTasks, verifyCodexTaskFiles } from './codex-task-process';

const closing = new AbortController();
appScope.add(() => closing.abort());
let running: AbortController | undefined;
let preparation: { phase: 'copying' | 'history' | 'binding'; startedAt: number } | null = null;
type JournalState = 'copied' | 'prepared' | 'bound';
const ledger = new KV<Record<string, { revision: string; path: string; state: JournalState; sessionId?: string }>>('codex-task-import');
let scanning: Promise<CodexTaskScan> | undefined;

function homeForTasks() {
  const bundle = pluginRegistry.get('codex')?.capabilities.sessionBundle;
  const home = bundle?.configRoot && resolveAgentHome({ providerId: 'codex', injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
    guguHome: process.env.GUGU_HOME ?? '', osHomeDir: homedir(), sourceEnv: { ...process.env, ...loginShellEnv() } });
  if (!home) throw importError('codex-import-unavailable');
  return home;
}

type Binding = { sessionId: string; projectId: string };

/** A route switch can fork the engine thread. Its imported id still belongs to the same live Gugu row. */
export async function importedCodexTasks(ids: string[], signal = closing.signal) {
  const imported = new Map<string, Binding>();
  if (!ids.length) return imported;
  const sessionsHere = await db.select({ id: sessions.providerSessionId, sessionId: sessions.id, projectId: sessions.projectId })
    .from(sessions).where(eq(sessions.provider, 'codex'));
  if (!sessionsHere.length) return imported;
  const current = new Map(sessionsHere.map(({ id, ...binding }) => [id, binding]));
  const live = new Map(sessionsHere.map(({ sessionId, projectId }) => [sessionId, { sessionId, projectId }]));
  const journal = await ledger.getAll();
  for (const id of ids) {
    const entry = journal[id];
    const binding = current.get(id) ?? (entry?.state === 'bound' && entry.sessionId ? live.get(entry.sessionId) : undefined);
    if (binding) imported.set(id, binding);
  }
  if (!imported.size) return imported;

  // Both the index and the binding can survive a missing rollout. Verify the files in the source worker.
  const managed = await readCodexTasks(homeForTasks().configRoot, signal, { ids: [...imported.keys()] });
  if (managed.reason === 'unsupported-index') throw importError('codex-import-index-unreadable');
  const present = new Set(managed.rows.map(row => row.id));
  for (const id of imported.keys()) if (!present.has(id)) imported.delete(id);
  return imported;
}

async function withoutImported(scan: CodexTaskScan): Promise<CodexTaskScan> {
  const imported = await importedCodexTasks([...scan.rows, ...scan.blocked].map(row => row.id));
  return { ...scan, rows: scan.rows.filter(({ id }) => !imported.has(id)), blocked: scan.blocked.filter(({ id }) => !imported.has(id)) };
}

export function scanCodexTaskImport() {
  return scanning ??= readCodexTasks(homeForTasks().userConfigRoot, closing.signal).then(withoutImported).finally(() => { scanning = undefined; });
}
export function codexTaskImportProgress() { return preparation; }
export function cancelCodexTaskImport() { running?.abort(); }

function writeJournal({ id, revision, relativePath: path }: CodexTaskSourceRow, state: JournalState, binding?: { sessionId: string }) {
  return ledger.setOrThrow(id, { revision, path, state, ...binding });
}

async function prepareHistory(
  home: ReturnType<typeof homeForTasks>, selected: CodexTaskSourceRow[], signal: AbortSignal,
  single?: CodexTaskSelection,
) {
  await ensureAgentHome(home);
  const ownership = new Map(selected.map(row => [row.relativePath, { id: row.id, primary: true }]));
  selected.forEach(row => row.files.forEach(({ relativePath }) => {
    if (!ownership.has(relativePath)) ownership.set(relativePath, { id: row.id, primary: false });
  }));
  // Use the same planner with the source-validated complete lineage as each session's bundle.
  const selectedHome = { ...home, upgradeHistory: [...ownership.keys()], historySession: (path: string) => ownership.get(path) ?? null };
  const sessionIds = new Set(selected.map(row => row.id));
  const plan = await planAgentHomeHistory(selectedHome, Number.MAX_SAFE_INTEGER, { sessionIds, includeShared: false });
  if (plan.issues.length || [...ownership.keys()].some(path => !plan.paths.includes(path))) throw importError('codex-import-source-changed');
  if (!single) preparation = { phase: 'copying', startedAt: Date.now() };
  await appendAgentHomeHistory(selectedHome, plan.paths, {
    signal, validate: async root => {
      await verifyCodexTaskFiles(root, selected, signal);
      const latest = await readCodexTasks(home.userConfigRoot, signal, single);
      const revisions = new Map(latest.rows.map(row => [row.id, row.revision]));
      if (latest.status !== 'ready' || selected.some(row => revisions.get(row.id) !== row.revision)) throw importError('codex-import-copy-changed');
    },
  });
  // Existing managed continuations are deliberately preserved, then validated before being bound.
  await verifyCodexTaskFiles(home.configRoot, selected, signal);
  for (const row of selected) await writeJournal(row, 'copied');
  if (!single) preparation = { phase: 'history', startedAt: Date.now() };
  await prepareManagedCodexHistory(home, signal, undefined, selected.map(row => ({ id: row.id, path: join(home.configRoot, row.relativePath) })));
  for (const row of selected) await writeJournal(row, 'prepared');
}

async function bindPrepared(row: CodexTaskSourceRow, configRoot: string, signal: AbortSignal,
  sessionView: ImportLocalSessionParams['sessionView'], birthGroup?: BirthGroup) {
  signal.throwIfAborted();
  const meta = { providerSessionId: row.id, title: row.title, cwd: row.cwd };
  const filePath = join(configRoot, row.relativePath);
  const binding = await bindLocalSession({ ...meta, engine: 'codex', filePath, sessionView, ...(birthGroup && { birthGroup }) }, meta);
  await writeJournal(row, 'bound', { sessionId: binding.sessionId });
  return binding;
}

/** The host preview has checked the file against the native scan roots. Never use the caller's id or cwd. */
export async function importCodexSession(params: ImportLocalSessionParams, preview: LocalSessionPreview) {
  if (!preview.providerSessionId) throw importError('session-no-id');
  if (!preview.cwd?.trim()) throw importError('session-no-cwd');
  const signal = closing.signal;
  const source = dirname(codexRolloutRoot(params.filePath));
  const home = { ...homeForTasks(), userConfigRoot: source };
  const single = { id: preview.providerSessionId, cwd: preview.cwd, title: preview.title, filePath: params.filePath };
  try {
    await resolveAgentHomeRoot('codex');
    const scan = await readCodexTasks(source, signal, single);
    const row = scan.rows[0];
    if (!row) throw importError('codex-import-source-changed');
    await prepareHistory(home, [row], signal, single);
    return bindPrepared(row, home.configRoot, signal, params.sessionView, params.birthGroup);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && parseImportError(error.message)) throw error;
    log.warn('[codex-task-import] Import failed', { error, sourceRoot: source });
    throw importError('codex-import-task-failed', basename(params.filePath));
  }
}

async function bindTask(row: CodexTaskSourceRow, configRoot: string, sourceRoot: string, signal: AbortSignal, birthGroup: BirthGroup | undefined): Promise<CodexTaskImportResult['items'][number]> {
  try {
    const binding = await bindPrepared(row, configRoot, signal, 'general', birthGroup);
    return { id: row.id, status: 'imported', projectId: binding.projectId, sessionId: binding.sessionId };
  } catch (error) {
    signal.throwIfAborted();
    log.warn('[codex-task-import] Task binding failed', { error, sourceRoot, filePath: join(configRoot, row.relativePath), sessionId: row.id });
    const known = error instanceof Error && parseImportError(error.message);
    return { id: row.id, status: 'failed', message: known ? error.message
      : importErrorMessage('codex-import-task-failed', basename(row.relativePath)) };
  }
}
/** Only source IDs/revisions cross RPC; paths/cwd/native IDs are reread by the host. */
export async function importCodexTasks(params: readonly ImportCodexTaskParams[], birthGroup?: BirthGroup): Promise<CodexTaskImportResult> {
  if (running) throw importError('codex-import-busy');
  if (!Array.isArray(params) || params.some((item: ImportCodexTaskParams | null | undefined) => !item || typeof item.id !== 'string' || typeof item.revision !== 'string')) throw importError('codex-import-selection-required');
  running = new AbortController();
  const signal = anySignal([running.signal, closing.signal]);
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
    const imported = await importedCodexTasks(params.map(item => item.id), signal);
    for (const request of new Map(params.map((item: ImportCodexTaskParams) => [item.id, item])).values()) {
      const row = available.get(request.id);
      if (!row) { result.items.push({ id: request.id, status: 'missing' }); continue; }
      if (row.revision !== request.revision) { result.items.push({ id: request.id, status: 'changed' }); continue; }
      const existing = imported.get(row.id);
      if (existing) result.items.push({ id: row.id, status: 'existing', ...existing });
      else selected.push(row);
    }
    if (!selected.length) return result;
    await prepareHistory(home, selected, signal);
    preparation = { phase: 'binding', startedAt: Date.now() };
    for (const row of selected) result.items.push(await bindTask(row, home.configRoot, sourceRoot, signal, birthGroup));
    return result;
  } catch (error) {
    signal.throwIfAborted();
    log.warn('[codex-task-import] Import failed', { error, sourceRoot });
    throw error instanceof Error && parseImportError(error.message) ? error : importError('codex-import-task-failed');
  } finally { running = undefined; preparation = null; }
}
