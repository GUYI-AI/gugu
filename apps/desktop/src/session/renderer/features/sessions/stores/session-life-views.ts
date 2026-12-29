// session-life 的唯一投影(LifeView)在渲染层的镜像 —— 会话所在那台机器的宿主每次转移后经 `sessionLifeViewChannel`
// 报来,第一次读某条会话时先向那台机器要一份当前的。只按 version 取新的,❌ 不在这里推断任何状态。
import { observable, reaction, runInAction, when } from 'mobx';
import type { SessionpageQueueAction } from '@gugu/session-core/session-record/contract';
import { lifeIsStarting, type LifeView } from '@shared/core/sessions/session-life';
import { sessionLifeViewChannel } from '@shared/core/sessions/sessionEvents';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { machineClient, onMachineReconnected } from '@renderer/lib/machine-clients';
import { mobxReadable } from '@/lib/mobxReadable';
import type { Readable } from '@/lib/selectStore';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { resendNativeInputByPerson } from '@/lib/nativeInputResend';
import { hostHasNoLifeView } from '@renderer/features/sessions/old-phone-host';
import { isUnregisteredSession } from './unregistered-session-lookup';

// Versions only compare within one machine and one link epoch (a restarted host counts from 1 again), so a link coming
// back drops that machine's views.
const views = observable.map<string, LifeView>();
const failures = observable.map<string, string>();
const requested = new Set<string>();
/** The link epoch each mirrored view was taken in: a version says nothing next to one of another epoch. */
const epochs = new WeakMap<LifeView, number>();

const RELOAD_NOTICE = {
  preserved: 'chat.reloadPreserved',
  replaced: 'chat.reloadReplaced',
  'route-switched': 'chat.reloadRouteSwitched',
} as const;

export type LifeRoute = {
  key: string;
  read: (sessionId: string) => Promise<LifeView>;
  listen: (accept: (view: LifeView) => void) => () => void;
  onLink?: (change: (open: boolean) => void) => () => void;
};
type MachineEntry = { readers: number; stop: () => void; epoch: number; connected: boolean; followed: Map<string, number> };
const machines = new Map<string, MachineEntry>();
const viewKey = (machine: string, sessionId: string) => `${machine}\u0000${sessionId}`;

function accept(machine: string, view: LifeView): void {
  const entry = machines.get(machine);
  if (entry?.connected === false) return;
  const key = viewKey(machine, view.sessionId);
  const current = views.get(key);
  if (current && current.version >= view.version) return;
  runInAction(() => {
    views.set(key, view);
    // The map keeps its own (observable) copy: the epoch goes with what readers get back from it.
    if (entry) epochs.set(views.get(key)!, entry.epoch);
    failures.delete(key);
  });
  // A first snapshot may contain an old reload result. Only a new completion gets a transient notice.
  if (current && view.kind === 'ready' && view.nativeSession && current.nativeSession !== view.nativeSession) {
    toast({ title: translateSessionMessage(RELOAD_NOTICE[view.nativeSession]), tier: 'info' });
  }
}

function dropMachine(machine: string): void {
  const prefix = viewKey(machine, '');
  for (const key of [...requested]) if (key.startsWith(prefix)) requested.delete(key);
  runInAction(() => {
    for (const key of [...views.keys()]) if (key.startsWith(prefix)) views.delete(key);
    for (const key of [...failures.keys()]) if (key.startsWith(prefix)) failures.delete(key);
  });
}

function newEpoch(route: LifeRoute, entry: MachineEntry, open: boolean): void {
  entry.epoch += 1;
  entry.connected = open;
  dropMachine(route.key);
  if (!open) return;
  for (const sessionId of entry.followed.keys()) void readLifeVia(route, sessionId).catch(() => undefined);
}

/**
 * `sessionId`: read again when the link comes back. Subscribe before any read (a push may beat it).
 * null: the machine's pushes only, no session read again on a new link (the desktop's mirror, read on demand).
 */
export function watchLife(route: LifeRoute, sessionId: string | null): () => void {
  let entry = machines.get(route.key);
  if (!entry) {
    const created: MachineEntry = { readers: 0, stop: () => undefined, epoch: 0, connected: true, followed: new Map() };
    const stopEvents = route.listen((view) => accept(route.key, view));
    const stopLink = route.onLink?.((open) => newEpoch(route, created, open)) ?? (() => undefined);
    created.stop = () => { stopEvents(); stopLink(); };
    machines.set(route.key, created);
    entry = created;
  }
  const active = entry;
  active.readers += 1;
  if (sessionId !== null) active.followed.set(sessionId, (active.followed.get(sessionId) ?? 0) + 1);
  return () => {
    if (sessionId !== null) {
      const left = active.followed.get(sessionId)! - 1;
      if (left) active.followed.set(sessionId, left);
      else active.followed.delete(sessionId);
    }
    // Nobody follows that machine's pushes: what is kept could go stale unnoticed.
    if (--active.readers === 0) { active.stop(); machines.delete(route.key); dropMachine(route.key); }
  };
}

/** A failure in this epoch is said next to the view mirrored so far (❌ dropped), until the session is read again. */
export async function readLifeVia(route: LifeRoute, sessionId: string): Promise<LifeView> {
  const epoch = machines.get(route.key)?.epoch;
  const key = viewKey(route.key, sessionId);
  runInAction(() => { failures.delete(key); });
  try {
    const view = await route.read(sessionId);
    if (machines.get(route.key)?.epoch === epoch) accept(route.key, view);
    return views.get(key) ?? view;
  } catch (error) {
    const unread = !hostHasNoLifeView(error) && machines.get(route.key)?.epoch === epoch;
    if (unread) runInAction(() => { failures.set(key, error instanceof Error ? error.message : String(error)); });
    throw error;
  }
}

export function lifeReadable(route: LifeRoute, sessionId: string): Readable<{ view: LifeView | null; error: string | null }> {
  const key = viewKey(route.key, sessionId);
  return mobxReadable(() => ({ view: views.get(key) ?? null, error: failures.get(key) ?? null }));
}

function desktopRoute(machine: string | null): LifeRoute {
  return {
    key: machine ?? '',
    read: (sessionId) => rpcOn(machine).sessions.lifeView(sessionId),
    listen: (deliver) => onMachineEvent(machine, sessionLifeViewChannel, deliver),
    onLink: (change) => onMachineReconnected(machine, () => change(true)),
  };
}

/**
 * False while that machine has no bridge yet: its page already says the link is down, and the next ask listens.
 * Followed for the page's life (never released, like the page): its sessions are read again when next asked.
 */
function listenOn(machine: string | null): boolean {
  if (machines.has(machine ?? '')) return true;
  if (machine && !machineClient(machine)) return false;
  watchLife(desktopRoute(machine), null);
  return true;
}

/** The session's lifecycle projection, or null until its host has answered the first read. */
export function sessionLifeView(sessionId: string): LifeView | null {
  const machine = machineRegistry.machineOf(sessionId);
  const key = viewKey(machine ?? '', sessionId);
  if (!listenOn(machine)) return views.get(key) ?? null;
  // @@@creation-before-the-host - a session this page is still creating has no row on its host, which would refuse the
  // read (`not found`). The page's state is observed, so what asked here asks again once the host has the row.
  if (isUnregisteredSession(sessionId)) return views.get(key) ?? null;
  if (!requested.has(key)) {
    requested.add(key);
    void readLifeVia(desktopRoute(machine), sessionId).catch((error: unknown) => {
      requested.delete(key);
      throw error;
    });
  }
  return views.get(key) ?? null;
}

/** Read the host's current view (also when this page already mirrors it): the newest version this page knows. */
export async function readSessionLife(sessionId: string): Promise<LifeView> {
  const machine = machineRegistry.machineOf(sessionId);
  listenOn(machine);
  return readLifeVia(desktopRoute(machine), sessionId);
}

/**
 * Whether `view` is newer than `than` (null: newer than nothing yet). Versions compare only within one link epoch: a view
 * of another epoch (or one read across an epoch change) is newer by itself — a link that came back drops the mirror, and
 * a restarted host counts from 1 again.
 */
export function lifeNewer(view: LifeView, than: LifeView | null): boolean {
  if (than === null) return true;
  const epoch = epochs.get(than);
  return epoch === undefined || epoch !== epochs.get(view) || view.version > than.version;
}

/**
 * The view that answers a start asked after `before` (as `readSessionLife` gave it): the first one newer than it
 * (`lifeNewer`) that is no longer starting (`lifeIsStarting`) or stopping. While it waits, a link that comes back reads this session again.
 * A read of this session that fails while it waits (its own, or one after the link came back) ends it with that failure.
 */
export async function lifeSettledAfter(sessionId: string, before: LifeView): Promise<LifeView> {
  const route = desktopRoute(machineRegistry.machineOf(sessionId));
  const key = viewKey(route.key, sessionId);
  const release = watchLife(route, sessionId);
  const epoch = machines.get(route.key)!.epoch;
  let stop = () => {};
  try {
    return await new Promise<LifeView>((resolve, reject) => {
      const settled = () => {
        const view = views.get(key);
        return !!view && !lifeIsStarting(view) && view.kind !== 'stopping' && lifeNewer(view, before);
      };
      const answered = when(settled, () => resolve(views.get(key)!));
      // `readLifeVia` records a failed read of this epoch for the session; the re-read on a link that came back fails there.
      const failed = reaction(() => failures.get(key), (failure) => { if (failure !== undefined) reject(new Error(failure)); });
      stop = () => { answered(); failed(); };
      // A read of a link that has been replaced says nothing: the new link reads this session again.
      if (!views.has(key)) readLifeVia(route, sessionId).catch((error) => { if (machines.get(route.key)?.epoch === epoch) reject(error); });
    });
  } finally {
    stop();
    release();
  }
}

/** The person stopped this session (also mid-start): its host's session-life tears it down and holds it. */
export function stopSessionLife(sessionId: string, confirmedVersion?: number): Promise<void> {
  return rpcOn(machineRegistry.machineOf(sessionId)).sessions.lifeStop(sessionId, confirmedVersion);
}

/** A change to the queue above the composer, made where the session runs: its host owns the waiting messages. */
export async function changeSessionQueue(sessionId: string, action: SessionpageQueueAction): Promise<void> {
  const result = await rpcOn(machineRegistry.machineOf(sessionId)).sessionTimeline.sessionQueue({ conversationId: sessionId, action });
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
}

/** The person discards their own message they stopped before it went. */
export function discardSessionLifeRow(sessionId: string, messageId: string): Promise<void> {
  return rpcOn(machineRegistry.machineOf(sessionId)).sessions.lifeDiscard(sessionId, messageId);
}

/** Resend one host-owned unknown input only after an explicit click. */
export function retryUnknownSessionInput(sessionId: string, messageId: string): Promise<boolean> {
  const machine = machineRegistry.machineOf(sessionId);
  return resendNativeInputByPerson(sessionId, messageId, machine,
    options => rpcOn(machine).sessions.lifeRetryUnknown(sessionId, messageId, options));
}

/** The person opened or retried this session: its host's session-life starts it (a page never starts a runtime). */
export function startSessionLife(sessionId: string): Promise<void> {
  return rpcOn(machineRegistry.machineOf(sessionId)).sessions.lifeStart(sessionId);
}

/** A side chat's page opens its fork entry in the source session's host (idempotent for the same parent and source). */
export function forkSessionLife(fork: { forkId: string; parentId: string; forkFromProviderSessionId: string }): Promise<void> {
  return rpcOn(machineRegistry.machineOf(fork.forkId)).sessions.lifeFork(fork);
}

/** The page closed this side chat: its host's session-life ends the fork entry. */
export function endSessionLife(forkId: string): Promise<void> {
  return rpcOn(machineRegistry.machineOf(forkId)).sessions.lifeEnd(forkId);
}
