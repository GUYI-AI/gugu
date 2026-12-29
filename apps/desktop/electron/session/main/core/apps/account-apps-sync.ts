import * as fs from 'node:fs';
import * as path from 'node:path';
import { appKey } from '@shared/extensions/app-identity';
import {
  appRecordSchema, baseAfter, isRemoved, reconcileApp, sameRecord, withWanted,
  type AppBase, type AppCode, type AppEntry, type AppRecord, type AppState, type AppStep,
} from '@shared/extensions/account-apps';
import { HERE_ALL } from '@shared/extensions/host-actions';
import type { AppsService } from './apps-service';

/**
 * This computer's Apps kept the same as the account's (`@shared/extensions/account-apps.ts` says how). A pass reads both,
 * applies here what the account changed through the entrances the person's own clicks use, installs what the person needs
 * here, then writes what only this computer changed. The base is kept per account beside the Apps, and moved only past
 * what was really applied or written.
 */

const BASE_FILE = '.account-sync.json';

type Records = Record<string, unknown>;

export interface AccountAppsMachine {
  service: AppsService;
  /** The signed-in account, null when signed out. */
  account(): Promise<{
    userId: string;
    read(): Promise<Records>;
    /** Applies `edit` to the latest rows; it may run again after another computer's write. */
    write(edit: (records: Records) => Records): Promise<void>;
  } | null>;
  /** This computer's device id, or null while it has none. */
  deviceId(): Promise<string | null>;
  /** Puts in the bytes `code` names, verified against its manifest digest. */
  install(appId: string, code: AppCode): Promise<void>;
  /** Removes the App and keeps its private data: the person removed it on another computer. */
  uninstall(appId: string): Promise<void>;
  setEnabled(appId: string, enabled: boolean): Promise<void>;
  setPermissionGranted(appId: string, permission: string, granted: boolean): Promise<void>;
  setSettings(appId: string, settings: AppState['settings']): Promise<void>;
  /** Settings, grants or switches changed here: open pages and lists read them again. */
  changed(appId: string): void;
  warn(message: string, detail: Record<string, unknown>): void;
}

interface Here {
  appId: string;
  state: AppState;
  /** The bytes here are this computer's own business: they are neither sent to the account nor replaced from it. */
  pinned: boolean;
  /** Put in by gugu's first-run set, not chosen by the person: it does not bring back what they removed. */
  byDefault: boolean;
}

function installedHere(machine: AccountAppsMachine): Map<string, Here> {
  const { service } = machine;
  const here = new Map<string, Here>();
  for (const { manifest } of service.list().extensions) {
    const id = manifest.id;
    try {
      const identity = service.identityOf(id);
      const state = identity && service.accountState(id);
      if (!identity || !state) continue;
      here.set(appKey(identity), {
        appId: id,
        state,
        pinned: state.code.origin === 'preinstalled' || service.variants(id).active !== 'upstream',
        byDefault: service.installedByDefault(id),
      });
    } catch (error) {
      machine.warn('an App could not be read for the account', { appId: id, error: String(error) });
    }
  }
  return here;
}

const idOfKey = (key: string) => key.slice(key.lastIndexOf('/') + 1);

function readBases(file: string): Record<string, Record<string, AppBase>> {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, AppBase>> : {};
}

const sameSettings = (a: AppState['settings'], b: AppState['settings']) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

/** Brings an installed App to what the account says of it, except its bytes. */
async function applyState(machine: AccountAppsMachine, appId: string, want: AppState): Promise<void> {
  const { service } = machine;
  const have = service.accountState(appId);
  if (!have) return;
  const manifest = service.get(appId).manifest;
  const declared = [...(manifest.permissions?.network ?? []), ...(manifest.permissions?.capabilities ?? [])];
  service.approvePermissions(appId, want.permissions);
  // Taken back first: nothing below may run with more than the person allows.
  for (const permission of declared) {
    const revoked = want.revoked.includes(permission);
    if (revoked !== have.revoked.includes(permission)) await machine.setPermissionGranted(appId, permission, !revoked);
  }
  if (want.enabled !== have.enabled) await machine.setEnabled(appId, want.enabled);
  if (want.autoUpdate !== have.autoUpdate) service.setAutoUpdate(appId, want.autoUpdate);
  if (want.toolsListed !== have.toolsListed) service.setDisclosure(appId, want.toolsListed ? 'full' : 'progressive');
  const identity = service.identityOf(appId)!;
  if (want.everyAgent !== have.everyAgent) service.setGivenHere(identity, want.everyAgent ? [HERE_ALL] : []);
  for (const site of new Set([...Object.keys(want.credentials), ...Object.keys(have.credentials)])) {
    if (want.credentials[site] !== have.credentials[site]) service.setCredentialChoice(appId, site, want.credentials[site] ?? null);
  }
  if (want.scripts.some((digest) => !have.scripts.includes(digest))) service.approveScripts(appId, want.scripts);
  if (!sameSettings(want.settings, have.settings)) await machine.setSettings(appId, want.settings);
  machine.changed(appId);
}

async function applyStep(machine: AccountAppsMachine, key: string, step: AppStep, here: Here | undefined): Promise<void> {
  if (step.kind === 'keep') return;
  if (step.kind === 'uninstall') {
    await machine.uninstall(here!.appId);
    return;
  }
  const appId = here?.appId ?? idOfKey(key);
  const { code } = step.record;
  const have = here?.state.code;
  if (!have || have.digest !== code.digest || have.version !== code.version) {
    // Another publisher's App holds the id here: one computer keeps one of them, and replacing it is the person's to ask.
    if (!here && machine.service.isInstalled(appId)) throw new Error(`another App called ${appId} is installed here`);
    await machine.install(appId, code);
  }
  await applyState(machine, appId, step.record);
}

/** What each App of this computer and of the account asks of this computer. */
function planSteps({ machine, rows, base, before, removed, deviceId }: {
  machine: AccountAppsMachine;
  rows: Records;
  base: Record<string, AppBase>;
  before: Map<string, Here>;
  removed: Set<string>;
  deviceId: string | null;
}) {
  const readable = new Set([...before.values()].map(({ appId }) => appId));
  // Not found here is not uninstalled: an App this computer took, or whose folder is here, and that cannot be read now is
  // unknown, and neither side is touched until it reads again or the person uninstalls it.
  const unknown = (key: string) => !before.has(key) && !removed.has(key)
    && ((!!base[key] && !isRemoved(base[key])) || (!readable.has(idOfKey(key)) && machine.service.isInstalled(idOfKey(key))));

  // A record this build cannot read is a newer gugu's: left alone, here and in the account.
  const remote = new Map<string, AppRecord | undefined>();
  const unread = new Set<string>();
  for (const [key, value] of Object.entries(rows)) {
    const parsed = appRecordSchema.safeParse(value);
    if (parsed.success) remote.set(key, parsed.data);
    else unread.add(key);
  }

  return [...new Set([...remote.keys(), ...before.keys(), ...Object.keys(base), ...removed])]
    .filter((key) => !unread.has(key) && !unknown(key))
    .flatMap((key) => {
      const record = remote.get(key);
      const here = before.get(key);
      // A preinstalled App this build does not ship is not this computer's to install.
      if (!here && record && !isRemoved(record) && record.code.origin === 'preinstalled') return [];
      const theirs = record && !isRemoved(record) ? record : undefined;
      const local = here && (here.pinned && theirs ? { ...here.state, code: theirs.code } : here.state);
      // What gugu put in by itself takes a removal, however late it arrived.
      const taken = here?.byDefault && record && isRemoved(record) ? undefined : base[key];
      const asked = { wanted: !!deviceId && !!theirs?.wanted?.includes(deviceId), uninstalled: removed.has(key) };
      return [{ key, record, here, step: reconcileApp(record, local, taken, asked) }];
    });
}

/** What the account is to be told: each record that differs from what it has. */
function changesOf(steps: ReturnType<typeof planSteps>, after: Map<string, Here>, deviceId: string | null) {
  return steps.flatMap(({ key, record, step }) => {
    let next = step.kind === 'uninstall' ? record : step.record;
    // This computer has it now: it no longer waits for it.
    if (next && !isRemoved(next) && deviceId && after.has(key) && next.wanted?.includes(deviceId)) next = waitingFor(next, next.wanted.filter((id) => id !== deviceId));
    if (!next || sameRecord(next, record)) return [];
    if (!isRemoved(next)) {
      // The computer named for the bytes is one that has them: this one, when the bytes written are its own.
      const theirs = record && !isRemoved(record) ? record.code : undefined;
      const mine = !theirs || theirs.digest !== next.code.digest;
      const device = mine ? deviceId ?? undefined : theirs.device;
      next = { ...next, code: { ...next.code, ...(device ? { device } : {}) } };
    }
    return [{ key, from: record, to: next }];
  });
}

/** Moves the base past what this computer now has of each step, and drops the notes of removals the account heard. */
function keepBase(machine: AccountAppsMachine, base: Record<string, AppBase>, done: ReturnType<typeof planSteps>,
  after: Map<string, Here>, removed: Set<string>): void {
  for (const { key, record, step } of done) {
    const written = step.kind === 'uninstall' ? record : step.record;
    const here = after.get(key);
    const theirs = written && !isRemoved(written) ? written : undefined;
    const local = here && (here.pinned && theirs ? { ...here.state, code: theirs.code } : here.state);
    const next = baseAfter(written, local, base[key]);
    if (next) base[key] = next;
    else delete base[key];
    // The account says removed, or has no such App: this computer's note of the removal has done its work.
    if (removed.has(key) && !here && (!written || isRemoved(written))) machine.service.forgetRemoved(key);
  }
}

/** One pass; why each App that is not yet as the account has it is not. */
export async function syncAccountApps(machine: AccountAppsMachine): Promise<Map<string, string>> {
  const failed = new Map<string, string>();
  const account = await machine.account();
  if (!account) return failed;
  const [rows, deviceId] = [await account.read(), await machine.deviceId()];
  const file = path.join(machine.service.root, BASE_FILE);
  const bases = readBases(file);
  const base = bases[account.userId] ?? {};
  const before = installedHere(machine);
  const removed = new Set(machine.service.removedApps());
  const steps = planSteps({ machine, rows, base, before, removed, deviceId });
  // Removals first: an id changes publisher by removing one and installing the other.
  steps.sort((a, b) => Number(b.step.kind === 'uninstall') - Number(a.step.kind === 'uninstall'));

  for (const { key, step, here } of steps) {
    try {
      await applyStep(machine, key, step, here);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      failed.set(key, why);
      machine.warn('an App is not yet as the account has it', { app: key, error: why });
    }
  }

  const after = installedHere(machine);
  const changes = changesOf(steps, after, deviceId);

  const refused = new Set<string>();
  if (changes.length) {
    await account.write((latest) => {
      refused.clear();
      const out = { ...latest };
      for (const { key, from, to } of changes) {
        // Another computer wrote this App meanwhile: its broadcast brings the next pass, which merges again.
        if (sameRecord(out[key] as AppRecord | undefined, from)) out[key] = to;
        else refused.add(key);
      }
      return out;
    });
  }

  keepBase(machine, base, steps.filter(({ key }) => !refused.has(key)), after, removed);
  bases[account.userId] = base;
  fs.mkdirSync(machine.service.root, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(bases, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  return failed;
}

function waitingFor({ wanted: _wanted, ...record }: AppEntry, wanted: string[]): AppEntry {
  return wanted.length ? { ...record, wanted } : record;
}

/**
 * The person needs this App on computer `deviceId`: the account says so, and that computer installs it in its next pass
 * (at once when online). An App the account does not have is left alone.
 */
export async function wantOn(machine: AccountAppsMachine, key: string, deviceId: string): Promise<void> {
  const account = await machine.account();
  if (!account) return;
  await account.write((latest) => withWanted(latest, key, deviceId));
}

/** An App of the account's that this computer does not have. */
export interface AccountApp {
  key: string;
  appId: string;
  record: AppEntry;
}

export async function accountAppsNotHere(machine: AccountAppsMachine): Promise<AccountApp[]> {
  const account = await machine.account();
  if (!account) return [];
  const rows = await account.read();
  // Taken off here and the account not told yet: it is going, not one to open again.
  const removed = new Set(machine.service.removedApps());
  return Object.entries(rows).filter(([key]) => !removed.has(key)).flatMap(([key, value]) => {
    const record = appRecordSchema.safeParse(value);
    const appId = idOfKey(key);
    if (!record.success || isRemoved(record.data) || record.data.code.origin === 'preinstalled' || machine.service.isInstalled(appId)) return [];
    return [{ key, appId, record: record.data }];
  });
}

/** What of this computer the account keeps: the same text means a change on disk is none of the account's. */
export const snapshotOf = (machine: AccountAppsMachine): string =>
  JSON.stringify([[...installedHere(machine)].map(([key, { state }]) => [key, state]), machine.service.removedApps()]);

/**
 * Keeps passing: on each call of the returned function (the account said something changed) and when this computer's Apps
 * change on disk, whichever process wrote them. One pass at a time; what arrives meanwhile is one more after it.
 */
export function followAccountApps(machine: AccountAppsMachine): { changed(): Promise<void>; why(key: string): string | undefined; stop(): void } {
  let running: Promise<void> | null = null;
  let failed = new Map<string, string>();
  let again = false;
  let seen: string | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;

  const changed = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        try {
          const started = snapshotOf(machine);
          failed = await syncAccountApps(machine);
          // What changed here meanwhile — by this pass or by the person — is looked at once more; a pass that changes
          // nothing here ends it.
          seen = snapshotOf(machine);
          if (seen !== started) again = true;
        } catch (error) {
          machine.warn('the account\'s Apps could not be synced', { error: error instanceof Error ? error.message : String(error) });
        }
      } while (again);
    })().finally(() => { running = null; });
    return running;
  };

  fs.mkdirSync(machine.service.root, { recursive: true });
  const watcher = fs.watch(machine.service.root, () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      // A pass looks again by itself at what changed while it ran; the writes it made end here.
      if (!running && snapshotOf(machine) !== seen) void changed();
    }, 500);
  });

  return {
    changed,
    why: (key) => failed.get(key),
    stop: () => {
      if (debounce) clearTimeout(debounce);
      watcher.close();
    },
  };
}
