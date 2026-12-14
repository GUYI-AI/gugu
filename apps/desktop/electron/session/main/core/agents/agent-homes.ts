import { prepareManagedCodexHistory as prepareCodexHistoryAtHome } from './managed-codex-history';
import { access, readdir } from 'node:fs/promises';
import { startNativeCodexHistoryRelocation, nativeCodexHistoryCounts, nativeCodexHistoryPreparation } from './codex-native-history';
import { homedir } from 'node:os';
import { eq } from 'drizzle-orm';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import type { AgentHomeGroupId } from '@gugu/session-core/agents/plugins';
import {
  AgentHomeMigrationFailure, AgentHomeSpaceError, appendAgentHomeHistory, claimWindowsProfileDiagnostic, planAgentHomeHistory, checkAgentHomeImportSpace, diffAgentHome, hasReferableSignIn, importAgentHome, readAgentHomeMarker, referenceSignIn, reimportAgentHome, resolveAgentHome,
  scanAgentHome, updateAgentHomeSource, type AgentHomeImportIssue, type AgentSignInSource,
} from '@gugu/session-core/agents/plugins/helpers';
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config';
import { db } from '@main/db/client';
import { KV } from '@main/db/kv';
import { sessions } from '@main/db/schema';
import { ensureAgentDependenciesProbed, localDependencyManager } from '@main/core/dependencies/dependency-managers';
import { log } from '@main/lib/logger';
import { loginShellEnv } from '@main/utils/userEnv';
import type { DependencyId } from '@gugu/session-core/deps/runtime';
import { codexTerminalSignedIn, migrateOwnedHarnessAccounts } from './harness-connections';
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
 * A loop over harnesses goes on past one whose person's root cannot be resolved (the account's profile folder is
 * unavailable): that harness is reported and left for its own session start to fail loudly, ❌ recorded as prepared.
 */
function homeOrDefer(providerId: string): ReturnType<typeof homeFor> {
  try {
    return homeFor(providerId);
  } catch (error) {
    return deferHome(providerId, error);
  }
}

function deferHome(providerId: string, error: unknown): null {
  if (claimWindowsProfileDiagnostic(error, 'log')) log.error('Could not resolve the person\'s configuration root; deferring this harness', { providerId, error: error instanceof Error ? error.name : typeof error });
  reportAgentHomeMigrationFailure(error, 'inventory');
  return null;
}

/** Resolve the lazy source root at the read boundary, not while obtaining a managed home. */
function sourceRootOrDefer(home: AgentHome): string | null {
  try {
    return home.userConfigRoot;
  } catch (error) {
    return deferHome(home.providerId, error);
  }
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

const upgradeState = new KV<{ providers: string[]; inventory: Record<string, boolean>; carried: string[]; carriedFromHarnessHome: string[] }>('agent-home-upgrade');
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
      const home = homeOrDefer(providerId);
      if (home && !await readAgentHomeMarker(home) && sourceRootOrDefer(home) !== null) entries.push({ home, groups: new Set(defaultAgentHomeGroups(home.importGroups)) });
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
  if (Object.keys(changed).length) await upgradeState.setOrThrow('inventory', { ...inventory, ...changed });
  // priorProfile is stable on restart. An all-false first inventory is not an
  // upgrade, while old tasks discovered in this plan still prove an old profile.
  firstInstallProfile = !priorProfile && !previous && !Object.values({ ...inventory, ...changed }).some(Boolean);
  inventoryComplete = unknown.every(({ metadata: { id } }) => Object.hasOwn(changed, id));
  return new Set(Object.entries({ ...inventory, ...changed }).filter(([, installed]) => installed).map(([id]) => id));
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
  startNativeCodexHistoryRelocation(homeOrDefer('codex'), migrationAbort.signal);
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
  const home = homeFor(providerId);
  if (!home) return;
  let pending = automaticAttempts.get(providerId);
  if (!pending) {
    migrationPreparation.set(providerId, { phase: 'preparing', startedAt: Date.now(), attempt: 1 });
    pending = (async () => {
      // The carry does not wait on the import: a deferred or failed import must not leave Gugu's chats behind.
      let importFailure: unknown;
      if (providers?.has(providerId) && !await readAgentHomeMarker(home)) {
        migrationPreparation.set(providerId, { phase: 'copying', startedAt: Date.now(), attempt: 1 });
        await admitAutomaticImports(providers)
          .then(() => importHarnessHome(providerId, defaultAgentHomeGroups(home.importGroups), false, true))
          .catch((error: unknown) => { importFailure = error; });
      }
      await carryGuguChats(home);
      if (importFailure) throw importFailure;
    })().catch(async (error: unknown) => {
      if (migrationAbort.signal.aborted) return;
      const { cause, stage } = error instanceof AgentHomeMigrationFailure ? error : { cause: error, stage: 'marker' as const };
      if (cause instanceof AgentHomeSpaceError) { migrationSpace = cause.space; log.info('Deferred configuration migration until disk space is available'); return; }
      if ((cause as NodeJS.ErrnoException)?.code === 'ENOSPC' && providers) {
        spaceAdmission = undefined;
        await admitAutomaticImports(providers).catch(() => undefined);
      }
      // Stage plus the reason: a system error by errno and syscall (its message names absolute user paths), the
      // importer's own errors by message (it names paths relative to the configuration root).
      if (claimWindowsProfileDiagnostic(cause, 'log')) logAutomaticImportFailure(providerId, stage, cause);
      reportAgentHomeMigrationFailure(cause, stage);
    }).finally(() => migrationPreparation.delete(providerId));
    automaticAttempts.set(providerId, pending);
  }
  await pending;
}

function logAutomaticImportFailure(providerId: string, stage: string, cause: unknown) {
  const { code, syscall } = (cause ?? {}) as NodeJS.ErrnoException;
  log.error('Automatic harness configuration import failed', {
    providerId,
    stage,
    error: cause instanceof Error ? cause.name : typeof cause,
    code: code ?? null,
    syscall: code ? syscall ?? null : null,
    message: !code && cause instanceof Error ? cause.message : null,
  });
}

/**
 * @@@carry-gugu-chats - Gugu's own chats of a harness (the native ids its sessions table records, widened by
 * `historyClosure`) are carried once from the person's root into Gugu's: earlier versions ran a harness in either root
 * depending on its import marker (regressed in #4365). Per session, by its primary file: missing or identical is added,
 * Gugu's copy that the person's append-only transcript extends is brought up to date, any other difference keeps
 * Gugu's copy. The person's root is never written. Since the person's root follows the harness's own home rule
 * (`harnessOsHome`) the record is `carriedFromHarnessHome`; an older `carried` record counts only where that root did
 * not move. Where it did (Codex on Windows when USERPROFILE is not the profile folder) the old carry looked in the wrong
 * folder and found nothing, so it runs once more; the per-session rules keep that idempotent.
 */
async function carryGuguChats(home: AgentHome): Promise<void> {
  if (!home.historySession || (await upgradeState.get('carriedFromHarnessHome'))?.includes(home.providerId)) return;
  // A carry recorded before `harnessOsHome` stands where the person's root did not move; where it did, it looked in
  // the wrong place and runs once more.
  if (home.legacyUserConfigRoot === home.userConfigRoot && (await upgradeState.get('carried'))?.includes(home.providerId)) return;
  const recorded = db.select({ id: sessions.providerSessionId }).from(sessions).where(eq(sessions.provider, home.providerId)).all()
    .flatMap(({ id }) => id ? [id] : []);
  if (recorded.length) {
    migrationPreparation.set(home.providerId, { phase: 'history', startedAt: Date.now(), attempt: 1 });
    const own = new Set(recorded.map((id) => id.toLowerCase()));
    const ids = { has: (id: string) => own.has(id.toLowerCase()) };
    const selection = home.historyClosure ? await home.historyClosure(home.userConfigRoot, ids, migrationAbort.signal) : ids;
    // Every one of Gugu's own chats is carried; only free disk space bounds it (appendAgentHomeHistory checks).
    const plan = await planAgentHomeHistory(home, Number.POSITIVE_INFINITY, { sessionIds: selection, includeShared: false });
    // A folder that could not be read may hold chats: carry what was read, but ❌ record the carry as done.
    const unread = plan.issues.filter((issue) => issue.reason === 'unreadable').length;
    const result = plan.paths.length
      ? await appendAgentHomeHistory(home, plan.paths, { signal: migrationAbort.signal, validate: async () => {}, extend: true })
      : { added: [], preserved: [], extended: [] };
    // Codex resumes through its thread index; the manual task import prepares it the same way.
    if (home.providerId === 'codex' && plan.paths.length) await prepareManagedCodexHistory(home);
    log.info('Carried Gugu chats into the managed root', { providerId: home.providerId,
      added: result.added.length, extended: result.extended.length, kept: result.preserved.length, overLimit: plan.skipped.length, unread });
    if (unread) throw new AgentHomeMigrationFailure('history', new Error(`${unread} history paths could not be read; the carry runs again next start`));
  }
  await recordCarried(home.providerId);
}

// Harnesses are prepared in parallel; their records go through one queue so none overwrites another's.
let carriedWrites: Promise<void> = Promise.resolve();
function recordCarried(providerId: string): Promise<void> {
  carriedWrites = carriedWrites.catch(() => undefined).then(async () => {
    const carried = await upgradeState.get('carriedFromHarnessHome') ?? [];
    if (!carried.includes(providerId)) await upgradeState.setOrThrow('carriedFromHarnessHome', [...carried, providerId]);
  });
  return carriedWrites;
}

export function defaultAgentHomeGroups(groups: readonly { id: AgentHomeGroupId }[]): AgentHomeGroupId[] {
  return groups.filter((group) => group.id !== 'hooks').map((group) => group.id);
}

type AgentHome = NonNullable<ReturnType<typeof homeFor>>;

async function hasFirstInstallSource(home: AgentHome): Promise<boolean> {
  if (await readAgentHomeMarker(home)) return false;
  // Detection is read-only and does not require the original CLI to remain
  // installed. An absent or empty native directory is not an import offer.
  const root = sourceRootOrDefer(home);
  if (root === null) return false;
  const entries = await readdir(root).catch((error: NodeJS.ErrnoException) => {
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

// oldSessionsSkipped/historyImport are only in markers written before the upgrade stopped copying history.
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
    ...(nativeHistory ? { nativeHistory } : {}),
    ...(nativePreparation ? { migrationPreparation: nativePreparation } : {}),
    ...sharedImportFields(scan.marker),
    ...(scan.marker?.signInSource ? { signInSource: scan.marker.signInSource } : {}),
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
    const home = homeOrDefer(providerId);
    if (!home || (firstInstallOnly ? !await hasFirstInstallSource(home) : sourceRootOrDefer(home) === null)) continue;
    const row = await scanResolvedAgentHome(home, providerId, plugin.metadata.name, upgradedOnly);
    if (row) rows.push(firstInstallOnly ? { ...row, signedIn: await hasTerminalSignIn(home, providerId) } : row);
  }
  return rows;
}

/** One agent's unreadable sign-in cannot hide the others' rows; it is simply not offered. */
function hasTerminalSignIn(home: AgentHome, providerId: string): Promise<boolean> {
  const found = providerId === 'codex' ? codexTerminalSignedIn({ ...process.env, ...loginShellEnv() }) : hasReferableSignIn(home);
  return found.catch(() => {
    log.warn('Could not read the terminal sign-in at first run', { providerId });
    return false;
  });
}

const imports = new Map<string, ReturnType<typeof importHarnessHomeOnce>>();

/**
 * `automatic`: the upgrade's own import, run before the harness first starts in Gugu's root, so it may stage the whole
 * root and swap it in. A person's import is never staged: the harness may already be running there.
 * `signInSource`: first run's answer, which no other import gives.
 */
export async function importHarnessHome(providerId: string, groups: readonly AgentHomeGroupId[], skip = false, automatic = false, signInSource?: AgentSignInSource) {
  const home = homeFor(providerId);
  if (!home) throw new Error('This harness has no managed configuration root');
  const existing = imports.get(home.configRoot);
  if (existing) return existing;
  const pending = importHarnessHomeOnce(home, providerId, skip ? [] : groups, skip, automatic, signInSource);
  imports.set(home.configRoot, pending);
  try { return await pending; }
  finally { imports.delete(home.configRoot); }
}

type SignInNotice = Awaited<ReturnType<typeof migrateOwnedHarnessAccounts>>;

/** A sign-in that could not be linked or copied is one to sign in to again; the configuration is imported either way. */
function bringDeclaredSignIn(home: AgentHome) {
  return referenceSignIn(home).catch((error: unknown) => {
    if (claimWindowsProfileDiagnostic(error, 'log')) log.warn('Could not reference the terminal sign-in', { providerId: home.providerId });
    reportAgentHomeMigrationFailure(error, 'sign-in');
    return 'relogin' as const;
  });
}

/**
 * The upgrade brings the person's sign-in by reference as the harness declares it (`configRoot.signIn`). Codex and
 * Claude keep their account connections, which reference or carry the sign-in themselves.
 */
async function migrateUpgradeSignIn(home: AgentHome, providerId: string, reportNotice: (notice: SignInNotice) => void) {
  if (home.signIn) {
    const upgradeSignIn = await bringDeclaredSignIn(home);
    return upgradeSignIn ? { upgradeSignIn } : undefined;
  }
  if (providerId !== 'claude' && providerId !== 'codex') return;
  const notice = await migrateOwnedHarnessAccounts(providerId, { ...process.env, ...loginShellEnv() }, true);
  reportNotice(notice);
  return { upgradeSignIn: notice.upgradeSignIn, terminalNeedsSignIn: notice.terminalNeedsSignIn };
}

async function cleanLegacyAgentHome(home: AgentHome, groups: readonly AgentHomeGroupId[]): Promise<AgentHomeImportIssue[]> {
  const cleanupIssues: AgentHomeImportIssue[] = [];
  await checkAgentHomeImportSpace([{ home, groups: new Set(groups) }]);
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

async function importHarnessHomeOnce(home: AgentHome, providerId: string, groups: readonly AgentHomeGroupId[], skip: boolean, automatic: boolean, signInSource?: AgentSignInSource) {
  const migration = automatic && !skip && !!(await upgradeProviders())?.has(providerId);
  let notice: SignInNotice | undefined;
  const cleanupIssues = migration && !(await readAgentHomeMarker(home)) ? await cleanLegacyAgentHome(home, groups) : [];
  const result = await importAgentHome(home, {
    skip, groups: new Set(groups), signInSource,
    // These hold their sign-in in files: it is linked in, and what could not be linked is signed in to in Gugu.
    ...(signInSource === 'terminal' && home.signIn ? {
      afterCommit: async () => ({ signInSource: await bringDeclaredSignIn(home) === 'reference' ? 'terminal' as const : 'gugu' as const }),
    } : {}),
    ...(migration ? {
      migratedFrom: 'shared' as const,
      upgradeSummary: (issues: readonly AgentHomeImportIssue[]) => ({ upgradeIssues: [...issues, ...cleanupIssues] }),
      afterCommit: () => migrateUpgradeSignIn(home, providerId, (nextNotice) => { notice = nextNotice; }),
    } : {}),
  });
  if (migration && result.marker.migratedFrom === 'shared') log.info('Imported previous harness configuration', {
    providerId, sourceRoot: home.userConfigRoot, configRoot: home.configRoot, groups: result.marker.groups,
    files: Object.keys(result.marker.files).length, skipped: result.issues.length,
  });
  if (providerId === 'codex') startNativeCodexHistoryRelocation(home, migrationAbort.signal);
  const issues = combineImportIssues(result.issues, cleanupIssues);
  return { issues, ...notice };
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
