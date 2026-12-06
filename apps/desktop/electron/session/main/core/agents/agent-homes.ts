import { prepareManagedCodexHistory as prepareCodexHistoryAtHome } from './managed-codex-history';
import { access, readdir } from 'node:fs/promises';
import { startNativeCodexHistoryRelocation, nativeCodexHistoryCounts, nativeCodexHistoryPreparation } from './codex-native-history';
import { homedir } from 'node:os';
import { eq } from 'drizzle-orm';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import type { AgentHomeGroupId } from '@gugu/session-core/agents/plugins';
import {
  AGENT_HISTORY_LIMIT, AgentHomeMigrationFailure, AgentHomeSpaceError, copyAgentHomeHistory, planAgentHomeHistory, readAgentHomePending, checkAgentHomeImportSpace, diffAgentHome, importAgentHome, readAgentHomeMarker, referenceSignIn, reimportAgentHome, resolveAgentHome,
  scanAgentHome, updateAgentHomeSource, type AgentHomeImportIssue,
} from '@gugu/session-core/agents/plugins/helpers';
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config';
import { db } from '@main/db/client';
import { KV } from '@main/db/kv';
import { sessions } from '@main/db/schema';
import { ensureAgentDependenciesProbed, localDependencyManager } from '@main/core/dependencies/dependency-managers';
import { log } from '@main/lib/logger';
import { loginShellEnv } from '@main/utils/userEnv';
import type { DependencyId } from '@gugu/session-core/deps/runtime';
import { migrateOwnedHarnessAccounts } from './harness-connections';
import { setAgentHomeUpgradePreparation } from './agent-home';
import { appScope } from '@main/app/app-scope';
import { reportAgentHomeMigrationFailure } from '../../../../foundation/error-summary-reporting-host';

/** Declarations own paths; this service adds desktop account migration and IPC-safe metadata. */
function homeFor(providerId: string) {
  const bundle = pluginRegistry.get(providerId)?.capabilities.sessionBundle;
  if (!bundle?.configRoot) return null;
  return resolveAgentHome({ providerId, injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
    guguHome: process.env.GUGU_HOME ?? '', osHomeDir: homedir(), sourceEnv: { ...process.env, ...loginShellEnv() } });
}
/**
 * 咕咕替这一家管着的配置根(`configRoot`,在 GUGU_HOME 下)和它认会话记录的规则(`historySession`)。永久删除只在
 * `configRoot` 里删引擎记录;`userConfigRoot`(用户自己的 ~/.claude、~/.codex,导入的会话原件在那里)❌ 碰。
 */
export function managedAgentHome(providerId: string) {
  return homeFor(providerId);
}
function hasOldSessions(providerId: string): boolean {
  return db.select({ id: sessions.id }).from(sessions).where(eq(sessions.provider, providerId)).limit(1).all().length > 0;
}

const upgradeState = new KV<{ providers: string[]; inventory: Record<string, boolean>; gateless: boolean; carried: string[] }>('agent-home-upgrade');
let upgradeProfile: boolean | undefined;
let firstInstallProfile = false;
let upgradeStartedAt = 0;
let upgradePlan: Promise<ReadonlySet<string>> | undefined;
let inventoryComplete = false;
const automaticAttempts = new Map<string, Promise<void>>();
let spaceAdmission: Promise<void> | undefined;
let migrationSpace: AgentHomeScan['migrationSpace'];
const migrationAbort = new AbortController();
appScope.add(() => migrationAbort.abort(new Error('Application is closing')));
const migrationPreparation = new Map<string, NonNullable<AgentHomeScan['migrationPreparation']>>();
const historyPlans = new Map<string, ReturnType<typeof planAgentHomeHistory>>();
function historyPlan(home: NonNullable<ReturnType<typeof homeFor>>) {
  let plan = historyPlans.get(home.configRoot);
  if (!plan) { plan = planAgentHomeHistory(home, AGENT_HISTORY_LIMIT, { sessionIds: guguSessionIds(home.providerId) }); historyPlans.set(home.configRoot, plan); }
  return plan;
}

/**
 * The upgrade brings Gugu's own sessions of a harness, never the person's: a session file whose id (`historySession`)
 * is one Gugu recorded, or the start of one (Gemini names a chat file after the first 8 characters of its id).
 */
function guguSessionIds(providerId: string): { has(id: string): boolean } {
  const ids = db.select({ id: sessions.providerSessionId }).from(sessions).where(eq(sessions.provider, providerId)).all()
    .flatMap(({ id }) => id ? [id.toLowerCase()] : []);
  return { has: (id) => ids.some((full) => full === id.toLowerCase() || (id.length >= 8 && full.startsWith(id.toLowerCase()))) };
}
async function prepareManagedCodexHistory(home: NonNullable<ReturnType<typeof homeFor>>) {
  migrationPreparation.set(home.providerId, { phase: 'history', startedAt: Date.now(), attempt: 1 });
  await prepareCodexHistoryAtHome(home, migrationAbort.signal, (progress) => {
    if (progress) migrationPreparation.set(home.providerId, { phase: 'history', startedAt: progress.startedAt, attempt: progress.attempt });
  });
  migrationAbort.signal.throwIfAborted();
}
function admitAutomaticImports(providers: ReadonlySet<string>): Promise<void> {
  spaceAdmission ??= (async () => {
    const entries = [];
    for (const providerId of providers) {
      const home = homeFor(providerId);
      if (home && !await readAgentHomeMarker(home) && !await readAgentHomePending(home)) entries.push({
        home, groups: new Set(defaultAgentHomeGroups(home.importGroups)), historyPaths: (await historyPlan(home)).paths,
      });
    }
    await checkAgentHomeImportSpace(entries);
  })().catch((error: unknown) => {
    if (error instanceof AgentHomeSpaceError) migrationSpace = error.space;
    throw error;
  });
  return spaceAdmission;
}

async function planUpgrade(priorProfile: boolean): Promise<ReadonlySet<string>> {
  const previous = await upgradeState.get('providers');
  const inventory = {
    ...await upgradeState.get('inventory'),
    ...Object.fromEntries((previous ?? []).map((providerId) => [providerId, true])),
  };
  // A profile originally created by Gugu can still predate a newly managed engine.
  const existingProfile = priorProfile || Boolean(previous) || Object.keys(inventory).length > 0;
  const unknown = pluginRegistry.getAll().filter((plugin) =>
    plugin.capabilities.sessionBundle?.configRoot && !Object.hasOwn(inventory, plugin.metadata.id));
  const observed = existingProfile && unknown.length > 0 && await ensureAgentDependenciesProbed(localDependencyManager)
    .then(() => true, () => { log.warn('Could not finish the harness inventory for configuration upgrade'); return false; });
  const changed: Record<string, boolean> = {};
  for (const { metadata: { id } } of unknown) {
    const status = localDependencyManager.get(id as DependencyId)?.status;
    if (hasOldSessions(id) || (existingProfile && status === 'available')) changed[id] = true;
    else if (!existingProfile || observed && status === 'missing') changed[id] = false;
  }
  if (!await upgradeState.get('gateless')) Object.assign(changed, await homesWithGuguChats(inventory));
  if (Object.keys(changed).length) await upgradeState.setOrThrow('inventory', { ...inventory, ...changed });
  await upgradeState.setOrThrow('gateless', true);
  // priorProfile is stable on restart. An all-false first inventory is not an
  // upgrade, while old tasks discovered in this plan still prove an old profile.
  firstInstallProfile = !priorProfile && !previous && !Object.values({ ...inventory, ...changed }).some(Boolean);
  inventoryComplete = unknown.every(({ metadata: { id } }) => Object.hasOwn(changed, id));
  return new Set(Object.entries({ ...inventory, ...changed }).filter(([, installed]) => installed).map(([id]) => id));
}

/**
 * Until managed homes always ran in Gugu's root, which root a home ran in depended on its import marker and on the
 * version (regressed in #4365): Gugu's chats of one harness can sit in the person's root, in Gugu's, or in both. The
 * first start of this version plans every home Gugu has chats of, marker or not, so its chats are carried over once.
 */
async function homesWithGuguChats(inventory: Record<string, boolean>): Promise<Record<string, boolean>> {
  const found: Record<string, boolean> = {};
  for (const [id, installed] of Object.entries(inventory)) {
    if (!installed && homeFor(id) && hasOldSessions(id)) found[id] = true;
  }
  return found;
}

/**
 * @@@carry-gugu-chats - once per harness, bring Gugu's own chats (the native ids its sessions table holds; for Codex
 * also the threads they spawned and the rollouts they forked from) from the person's root into Gugu's. Copy only:
 * a missing file is added, Gugu's copy that is a prefix of the person's gets the rest (copyAgentHomeHistory), any
 * other difference leaves both files as they are. The person's root is never written.
 */
async function carryGuguChats(home: AgentHome): Promise<void> {
  if (!home.historySession || !hasOldSessions(home.providerId)) return;
  const carried = await upgradeState.get('carried') ?? [];
  if (carried.includes(home.providerId)) return;
  const ids = home.providerId === 'codex' ? await codexChatClosure(home) : guguSessionIds(home.providerId);
  const plan = await planAgentHomeHistory(home, AGENT_HISTORY_LIMIT, { sessionIds: ids, includeShared: false });
  const issues = plan.paths.length ? await copyAgentHomeHistory(home, plan.paths, undefined, migrationAbort.signal) : [];
  if (home.providerId === 'codex' && plan.paths.length) await prepareManagedCodexHistory(home);
  log.info('Carried Gugu chats into the managed root', {
    providerId: home.providerId, files: plan.paths.length, leftAsIs: issues.length, overLimit: plan.skipped.length,
  });
  await recordCarried(home.providerId);
}

// Harnesses are prepared in parallel; their records go through one queue so none overwrites another's.
let carriedWrites: Promise<void> = Promise.resolve();
function recordCarried(providerId: string): Promise<void> {
  carriedWrites = carriedWrites.catch(() => undefined).then(async () => {
    const carried = await upgradeState.get('carried') ?? [];
    if (!carried.includes(providerId)) await upgradeState.setOrThrow('carried', [...carried, providerId]);
  });
  return carriedWrites;
}

/** A Codex thread is resumed with the threads it spawned and the rollouts it was forked from. */
async function codexChatClosure(home: AgentHome): Promise<{ has(id: string): boolean }> {
  const own = guguSessionIds('codex');
  const { scanNativeRollouts, nativeHistoryClosure } = await import('@gugu/session-plugins/agents/codex-history');
  const inventory = await scanNativeRollouts(home.userConfigRoot, migrationAbort.signal);
  const extra = new Set<string>();
  for (const id of new Set(inventory.filter((file) => own.has(file.meta.id)).map((file) => file.meta.id))) {
    try {
      const { members, files } = nativeHistoryClosure(id, inventory);
      for (const member of members) extra.add(member.toLowerCase());
      for (const file of files) extra.add(file.rolloutId.toLowerCase());
    } catch (error) {
      log.warn('Could not read the whole history of a Gugu Codex thread; carrying what is there', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { has: (id) => own.has(id) || extra.has(id.toLowerCase()) };
}

function upgradeProviders(): Promise<ReadonlySet<string>> | undefined {
  if (upgradeProfile === undefined) return;
  upgradePlan ??= planUpgrade(upgradeProfile).finally(() => {
    if (!inventoryComplete) upgradePlan = undefined;
  });
  return upgradePlan;
}

export function initializeAgentHomeUpgrade(priorProfile: boolean): void {
  if (upgradeProfile !== undefined) return;
  upgradeProfile = priorProfile;
  upgradeStartedAt = Date.now();
  setAgentHomeUpgradePreparation(prepareAutomaticImport);
  startNativeCodexHistoryRelocation(homeFor('codex'), migrationAbort.signal);
  void upgradeProviders()?.then((ids) => Promise.allSettled([...ids].map(prepareAutomaticImport))).catch((error: unknown) => {
    log.error('Could not plan the managed configuration upgrade');
    reportAgentHomeMigrationFailure(error, 'inventory');
  });
}

async function prepareAutomaticImport(providerId: string): Promise<void> {
  const providers = await upgradeProviders()?.catch((error: unknown) => {
    reportAgentHomeMigrationFailure(error, 'inventory');
    return undefined;
  });
  if (!providers?.has(providerId)) return;
  let pending = automaticAttempts.get(providerId);
  if (!pending) {
    migrationPreparation.set(providerId, { phase: 'preparing', startedAt: Date.now(), attempt: 1 });
    pending = (async () => {
      const home = homeFor(providerId);
      if (!home) return;
      if (!await readAgentHomeMarker(home)) {
        migrationPreparation.set(providerId, { phase: 'copying', startedAt: Date.now(), attempt: 1 });
        await admitAutomaticImports(providers);
        // An upgrade is the import of a person who ticked every group and Sign-in (hooks stay a manual choice).
        await importHarnessHome(providerId, defaultAgentHomeGroups(home.importGroups), false, true);
      }
      await carryGuguChats(home);
    })().catch(async (error: unknown) => {
      if (migrationAbort.signal.aborted) return;
      const { cause, stage } = error instanceof AgentHomeMigrationFailure ? error : { cause: error, stage: 'marker' as const };
      if (cause instanceof AgentHomeSpaceError) { migrationSpace = cause.space; log.info('Deferred configuration migration until disk space is available'); return; }
      if ((cause as NodeJS.ErrnoException)?.code === 'ENOSPC') {
        spaceAdmission = undefined;
        await admitAutomaticImports(providers).catch(() => undefined);
      }
      // Stage plus the reason: a system error by errno and syscall (its message names absolute user paths), the
      // importer's own errors by message (it names paths relative to the configuration root).
      const { code, syscall } = (cause ?? {}) as NodeJS.ErrnoException;
      log.error('Automatic harness configuration import failed', {
        providerId,
        stage,
        error: cause instanceof Error ? cause.name : typeof cause,
        code: code ?? null,
        syscall: code ? syscall ?? null : null,
        message: !code && cause instanceof Error ? cause.message : null,
      });
      reportAgentHomeMigrationFailure(cause, stage);
    }).finally(() => migrationPreparation.delete(providerId));
    automaticAttempts.set(providerId, pending);
  }
  await pending;
}

export function defaultAgentHomeGroups(groups: readonly { id: AgentHomeGroupId }[]): AgentHomeGroupId[] {
  return groups.filter((group) => group.id !== 'hooks').map((group) => group.id);
}

type AgentHome = NonNullable<ReturnType<typeof homeFor>>;

async function hasFirstInstallSource(home: AgentHome): Promise<boolean> {
  if (await readAgentHomeMarker(home)) return false;
  // Detection is read-only and does not require the original CLI to remain
  // installed. An absent or empty native directory is not an import offer.
  const entries = await readdir(home.userConfigRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.some((name) => name !== '.DS_Store');
}

async function scanResolvedAgentHome(home: AgentHome, providerId: string, name: string, upgradedOnly: boolean): Promise<AgentHomeScan | undefined> {
  // Reads observe migration state without starting or waiting for the copy/index job.
  const planned = upgradedOnly && upgradeProfile !== undefined ? (await upgradeProviders())?.has(providerId) : false;
  const preparation = migrationPreparation.get(providerId) ?? (planned && !automaticAttempts.has(providerId)
    ? { phase: 'preparing' as const, startedAt: upgradeStartedAt, attempt: 1 } : undefined);
  if (preparation && !await readAgentHomeMarker(home)) {
    return { providerId, name, userRoot: home.userConfigRoot, sourceReadable: await access(home.userConfigRoot).then(() => true, () => false),
      importedAt: null, needsImport: true, sourceUpdated: false, migration: true, migrationPreparation: preparation,
      groups: [], issues: [], mcpSecrets: [], projectMcpCount: 0 };
  }
  const deferred = migrationSpace && (await upgradeProviders())?.has(providerId) && !await readAgentHomeMarker(home);
  if (deferred) {
    return { providerId, name, userRoot: home.userConfigRoot,
      sourceReadable: await access(home.userConfigRoot).then(() => true, () => false), importedAt: null, needsImport: true, sourceUpdated: false, migration: true,
      migrationSpace, groups: home.importGroups.map(({ id }) => ({ id, count: 0 })), issues: [], mcpSecrets: [], projectMcpCount: 0 };
  }
  return scanImportedAgentHome(home, providerId, name, upgradedOnly);
}

function sharedImportFields(marker: Awaited<ReturnType<typeof scanAgentHome>>['marker']) {
  if (marker?.migratedFrom !== 'shared') return {};
  return {
    upgraded: true, upgradeSignIn: marker.upgradeSignIn, terminalNeedsSignIn: marker.terminalNeedsSignIn,
    oldSessionsSkipped: marker.oldSessionsSkipped, upgradeIssues: marker.upgradeIssues, historyImport: marker.historyImport,
  };
}

async function scanImportedAgentHome(home: AgentHome, providerId: string, name: string, upgradedOnly: boolean): Promise<AgentHomeScan | undefined> {
  const nativeHistory = providerId === 'codex' ? await nativeCodexHistoryCounts(home) : undefined;
  const nativePreparation = providerId === 'codex' ? nativeCodexHistoryPreparation(home) : undefined;
  if (upgradedOnly) {
    // A provider with a failed or invalid import record cannot hide the other results.
    const marker = await readAgentHomeMarker(home).catch(() => null);
    if (marker?.migratedFrom !== 'shared' && !nativeHistory && !nativePreparation) return undefined;
  }
  const scan = await scanAgentHome(home);
  // The former copied-OAuth reminder is obsolete once the same account is a native reference.
  if (providerId === 'codex' && scan.marker?.upgradeSignIn) {
    const result = await migrateOwnedHarnessAccounts('codex', { ...process.env, ...loginShellEnv() });
    if (result.upgradeSignIn === 'reference') scan.marker.upgradeSignIn = 'reference';
  }
  const migration = !scan.marker && !!(await upgradeProviders())?.has(providerId);
  const sourceReadable = await access(home.userConfigRoot).then(() => true, () => scan.groups.some((group) => group.count > 0));
  return {
    providerId, name, userRoot: home.userConfigRoot, sourceReadable,
    importedAt: scan.marker?.importedAt ?? null, needsImport: !scan.marker,
    sourceUpdated: scan.sourceUpdated,
    migration,
    offersSignIn: !!home.signIn,
    ...(nativeHistory ? { nativeHistory } : {}),
    ...(nativePreparation ? { migrationPreparation: nativePreparation } : {}),
    ...sharedImportFields(scan.marker),
    groups: scan.groups, issues: scan.issues, mcpSecrets: scan.mcpSecrets, projectMcpCount: scan.projectMcpCount,
    ...(migration ? { unmarkedMcp: scan.mcpNames } : {}),
  };
}

export async function scanAgentHomes(providerIds?: readonly string[], upgradedOnly = false, firstInstallOnly = false): Promise<AgentHomeScan[]> {
  const rows: AgentHomeScan[] = [];
  if (firstInstallOnly) {
    await upgradeProviders();
    if (!firstInstallProfile) return rows;
  }
  const availableOnly = !providerIds && !upgradedOnly && !firstInstallOnly;
  if (availableOnly) await ensureAgentDependenciesProbed(localDependencyManager);
  for (const plugin of pluginRegistry.getAll()) {
    const providerId = plugin.metadata.id;
    if (providerIds && !providerIds.includes(providerId)) continue;
    if (availableOnly && localDependencyManager.get(providerId as DependencyId)?.status !== 'available') continue;
    const home = homeFor(providerId);
    if (!home || (firstInstallOnly && !await hasFirstInstallSource(home))) continue;
    const row = await scanResolvedAgentHome(home, providerId, plugin.metadata.name, upgradedOnly);
    if (row) rows.push(row);
  }
  return rows;
}

const imports = new Map<string, ReturnType<typeof importHarnessHomeOnce>>();

export async function importHarnessHome(providerId: string, groups: readonly AgentHomeGroupId[], skip = false, signIn = false) {
  const home = homeFor(providerId);
  if (!home) throw new Error('This harness has no managed configuration root');
  const existing = imports.get(home.configRoot);
  if (existing) return existing;
  const pending = importHarnessHomeOnce(home, providerId, skip ? [] : groups, skip, signIn && !skip);
  imports.set(home.configRoot, pending);
  try { return await pending; }
  finally { imports.delete(home.configRoot); }
}

type HistoryPlan = Awaited<ReturnType<typeof historyPlan>>;
type PendingAgentHome = Awaited<ReturnType<typeof readAgentHomePending>>;
type SignInNotice = Awaited<ReturnType<typeof migrateOwnedHarnessAccounts>>;

function importHistorySelection(home: AgentHome, plan: HistoryPlan | undefined) {
  const historyPaths = plan?.paths ?? [];
  const selectedSessionIds = new Set(historyPaths.flatMap((path) => {
    const session = home.historySession?.(path); return session?.primary ? [session.id] : [];
  }));
  const failedSessions = (issues: readonly AgentHomeImportIssue[]) => new Set(issues.flatMap((issue) => {
    const id = home.historySession?.(issue.path)?.id;
    return id && historyPaths.includes(issue.path) && selectedSessionIds.has(id) ? [id] : [];
  })).size;
  const historyIssues: AgentHomeImportIssue[] = plan ? [...plan.issues, ...plan.skipped.map(({ path }) => ({ path, reason: 'historyLimit' as const }))] : [];
  return { historyPaths, historyIssues, failedSessions };
}

function oldSessionsSkipped(issues: readonly AgentHomeImportIssue[]) {
  return issues.filter((issue) => issue.reason === 'historyLimit').length;
}

function upgradeImportSummary(
  plan: HistoryPlan | undefined,
  pending: PendingAgentHome,
  cleanupIssues: readonly AgentHomeImportIssue[],
  failedSessions: ReturnType<typeof importHistorySelection>['failedSessions'],
) {
  return (issues: readonly AgentHomeImportIssue[]) => ({
    oldSessionsSkipped: oldSessionsSkipped(issues),
    ...(plan ? { historyImport: { imported: plan.sessions - failedSessions(issues), skipped: plan.skipped.length + failedSessions(issues), sessionBytes: plan.sessionBytes, limitBytes: AGENT_HISTORY_LIMIT } } : pending?.historyImport ? { historyImport: pending.historyImport } : {}),
    upgradeIssues: [...issues, ...cleanupIssues],
  });
}

/**
 * "Sign-in" ticked (an upgrade always ticks it): reference the person's own sign-in as the harness declares it
 * (`configRoot.signIn`). Codex and Claude keep their account connections, which reference or carry the sign-in
 * themselves (`migrateOwnedHarnessAccounts`).
 */
async function bringSignIn(home: AgentHome, providerId: string, reportNotice: (notice: SignInNotice) => void) {
  if (home.signIn) {
    await referenceSignIn(home);
    return { upgradeSignIn: 'reference' as const };
  }
  if (providerId !== 'claude' && providerId !== 'codex') return;
  const notice = await migrateOwnedHarnessAccounts(providerId, { ...process.env, ...loginShellEnv() }, true);
  reportNotice(notice);
  return { upgradeSignIn: notice.upgradeSignIn, terminalNeedsSignIn: notice.terminalNeedsSignIn };
}

async function cleanLegacyAgentHome(
  home: AgentHome, groups: readonly AgentHomeGroupId[], historyPaths: readonly string[],
): Promise<AgentHomeImportIssue[]> {
  const cleanupIssues: AgentHomeImportIssue[] = [];
  await checkAgentHomeImportSpace([{ home, groups: new Set(groups), historyPaths }]);
  for (const { path, update } of home.legacyCleanup ?? []) {
    const issue = await updateAgentHomeSource(home, path, update);
    if (issue) cleanupIssues.push(issue);
  }
  return cleanupIssues;
}

function combineImportIssues(issues: readonly AgentHomeImportIssue[], cleanupIssues: readonly AgentHomeImportIssue[]) {
  return [...issues, ...cleanupIssues.filter((issue) =>
    !issues.some((item) => item.path === issue.path && item.reason === issue.reason))];
}

async function importHarnessHomeOnce(home: AgentHome, providerId: string, groups: readonly AgentHomeGroupId[], skip: boolean, signIn: boolean) {
  const migration = !skip && !!(await upgradeProviders())?.has(providerId);
  const pending = migration && providerId === 'codex' ? await readAgentHomePending(home) : null;
  const plan = migration && groups.length && !pending ? await historyPlan(home) : undefined;
  const { historyPaths, historyIssues, failedSessions } = importHistorySelection(home, plan);
  let notice: SignInNotice | undefined;
  const cleanupIssues = migration && !pending && !(await readAgentHomeMarker(home))
    ? await cleanLegacyAgentHome(home, groups, historyPaths)
    : [];
  const result = await importAgentHome(home, {
    skip, groups: new Set(groups), ...(migration ? { migratedFrom: 'shared' as const, historyPaths, historyIssues } : {}),
    ...(migration && providerId === 'codex' && groups.length ? { prepareAfterPublish: () => prepareManagedCodexHistory(home) } : {}),
    ...(migration ? { upgradeSummary: upgradeImportSummary(plan, pending, cleanupIssues, failedSessions) } : {}),
    ...(signIn ? { afterCommit: () => bringSignIn(home, providerId, (nextNotice) => { notice = nextNotice; }) } : {}),
  });
  if (migration && result.marker.migratedFrom === 'shared') log.info('Imported previous harness configuration', {
    providerId, sourceRoot: home.userConfigRoot, configRoot: home.configRoot, groups: result.marker.groups,
    files: Object.keys(result.marker.files).length, skipped: result.issues.length,
  });
  if (providerId === 'codex') startNativeCodexHistoryRelocation(home, migrationAbort.signal);
  const issues = combineImportIssues(result.issues, cleanupIssues);
  return { issues, ...notice, oldSessionsSkipped: oldSessionsSkipped(result.issues), historyImport: result.marker.historyImport };
}
export async function diffHarnessHome(providerId: string) {
  const home = homeFor(providerId);
  if (!home) throw new Error('This harness has no managed configuration root');
  return diffAgentHome(home);
}
export async function reimportHarnessHome(providerId: string, decisions: readonly { id: string; revision: string }[]) {
  const home = homeFor(providerId);
  if (!home) throw new Error('This harness has no managed configuration root');
  return reimportAgentHome(home, new Set(decisions.map((entry) => entry.id)), new Map(decisions.map((entry) => [entry.id, entry.revision])));
}
