import * as path from 'node:path';
import { webContents, type WebContents } from 'electron';
import type { FilePlace } from '@gugu/core/shared/ui/guguLink';
import { EXTENSION_BRIDGE_EVENT_CHANNEL, type ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import { placeLink, type FileOpenerCandidate } from '@shared/extensions/file-openers';
import { placeKey, sessionWorkspace, type AppPlace, type WorkspacePlace } from '@shared/extensions/app-runtime-protocol';
import { appBackgroundWebContentsId, postAppBackground } from './app-background-registry';
import { windowAppSelection } from './apps-root';
import { bindings, type SurfaceBinding } from '../app-pages/bindings';
import { screenOf } from '../../../../../shared/device-kind';

export function sendEvent(contents: WebContents, event: ExtensionHostEvent): void {
  contents.send(EXTENSION_BRIDGE_EVENT_CHANNEL, event);
}

/** Events to a page or the background page: their webContents, while it lives. */
export function hearOn(webContentsId: number): (event: ExtensionHostEvent) => boolean {
  return (event) => {
    if (screenOf() !== 'here' && postAppBackground(webContentsId, event)) return true;
    const contents = webContents.fromId(webContentsId);
    if (!contents || contents.isDestroyed()) return false;
    sendEvent(contents, event);
    return true;
  };
}

/**
 * Where a click opened a page: a working copy, a conversation, or `own` — the App's own page, in neither (真源原则 13).
 * What a link or a banner click opened is told to every page there: a session's tab is at its working copy and at its
 * agent's private chat both — no place outranks the other.
 */
type OpenedPlace = AppPlace | { session: string } | 'own';
/** A gugu link or a banner names a session's tab as `{ session }`: it is at that session's working copy. */
const whereKey = (opened: OpenedPlace) => (opened === 'own' ? 'own' : 'session' in opened ? sessionWorkspace(opened.session) : placeKey(opened));
function isAt(binding: SurfaceBinding, where: string): boolean {
  if (where === 'own') return !binding.workspace && !binding.resourceChat;
  return where === binding.workspace || (binding.resourceChat !== null && where === placeKey({ chat: binding.resourceChat }));
}

/**
 * #6387 Events meant for a page that is still opening — a link or a banner click just
 * asked for it. Held until a page of that extension binds there, then handed
 * over once; the preload keeps them until the page subscribes, so a slow page misses
 * nothing. Bounded in time: a page that never came is not a debt to pay much later.
 */
interface QueuedSurfaceEvent {
  selection: ReturnType<typeof windowAppSelection>;
  extensionId: string;
  where: string;
  /**
   * App 引用 pill: the file the event is for (a pill's place) — only a page bound to that file takes it: a chat file's id,
   * or a working-copy file's path (`fileOf`). Null: any page there.
   */
  item: string | null;
  event: ExtensionHostEvent;
  expiresAt: number;
}
const queuedSurfaceEvents: QueuedSurfaceEvent[] = [];
/** The file a page was opened for: a chat file's id, or a working-copy file's path. */
export const fileOf = (binding: SurfaceBinding) => binding.itemId ?? binding.filePath;
const QUEUED_SURFACE_EVENT_TTL_MS = 30_000;

/**
 * What waits for this page, handed over in the order it came — the page keeps the last (复核 71c15165 要改 1: newest first
 * put an older pill's place over the one the person clicked last). A pill's place goes only to a page of its file;
 * `itemsOnly`: the page was moved to another file (`retargetExtensionSurface`), not opened — what waits for any page is
 * not its.
 */
export function flushQueuedSurfaceEvents(webContentsId: number, binding: SurfaceBinding, itemsOnly = false): void {
  if (!queuedSurfaceEvents.length) return;
  const now = Date.now();
  const due: ExtensionHostEvent[] = [];
  const selection = windowAppSelection();
  for (let i = 0; i < queuedSurfaceEvents.length; ) {
    const queued = queuedSurfaceEvents[i]!;
    const mine = queued.extensionId === binding.extensionId && isAt(binding, queued.where)
      && (queued.event.type !== 'link' || queued.event.tab === binding.tabName)
      && (queued.item === null ? !itemsOnly && (queued.event.type !== 'link' || queued.event.file !== null || fileOf(binding) === null) : queued.item === fileOf(binding));
    if (queued.selection !== selection || queued.expiresAt < now || mine) {
      queuedSurfaceEvents.splice(i, 1);
      if (queued.selection === selection && queued.expiresAt >= now) due.push(queued.event);
    } else {
      i += 1;
    }
  }
  const contents = webContents.fromId(webContentsId);
  if (contents && !contents.isDestroyed()) for (const event of due) sendEvent(contents, event);
}

/**
 * #6387 Hand an event to one extension: its background page, and its pages where a click opened it (`opened`; null:
 * the background page alone).
 *
 * A page of that extension already open there gets it now; otherwise it waits for
 * the page being opened (see `queuedSurfaceEvents`). Returns what was reached, so the
 * caller can say so instead of assuming.
 */
export function deliverToApp(
  appId: string,
  event: ExtensionHostEvent,
  opened: OpenedPlace | null,
): { background: boolean; views: number } {
  const backgroundId = appBackgroundWebContentsId(appId);
  const background = backgroundId !== null && hearOn(backgroundId)(event);
  return { background, views: opened ? deliverToAppPages(appId, event, opened) : 0 };
}

export function deliverToAppPages(appId: string, event: ExtensionHostEvent, opened: OpenedPlace): number {
  let views = 0;
  const where = whereKey(opened);
  for (const [webContentsId, binding] of bindings) {
    if (binding.extensionId !== appId || !isAt(binding, where)) continue;
    if (event.type === 'link' && (event.tab !== binding.tabName || (event.file === null && fileOf(binding) !== null))) continue;
    const contents = webContents.fromId(webContentsId);
    if (!contents || contents.isDestroyed()) continue;
    sendEvent(contents, event);
    views += 1;
  }
  if (views === 0) {
    queuedSurfaceEvents.push({
      selection: windowAppSelection(),
      extensionId: appId,
      where,
      item: null,
      event,
      expiresAt: Date.now() + QUEUED_SURFACE_EVENT_TTL_MS,
    });
  }
  return views;
}

/**
 * App 引用 pill (148 17:21): the place a pill points at, for the page about to open that file (`item`) — never one bound
 * there now (each open is a page of its own, 摩擦单 F28: an older one there is on its way out), nor a page of another file
 * of that chat (复核 71c15165 要改 1). Held as a page still opening holds a gugu link's `link` event, handed over when a
 * page of that file binds there (or is moved to it).
 */
function deliverToOpeningPage(appId: string, event: ExtensionHostEvent, opened: AppPlace, item: string): void {
  queuedSurfaceEvents.push({ selection: windowAppSelection(), extensionId: appId, where: whereKey(opened), item, event, expiresAt: Date.now() + QUEUED_SURFACE_EVENT_TTL_MS });
}

/**
 * A pill's place in a chat file, for the App tab showing it: a page of that file in that chat already open is told now
 * (a tab already open is brought forward, not opened again); else the page about to open it, as `deliverToOpeningPage`.
 */
export function deliverToChatFilePage(appId: string, event: ExtensionHostEvent, chatId: string, itemId: string): void {
  let told = 0;
  for (const [webContentsId, binding] of bindings) {
    if (binding.extensionId !== appId || binding.resourceChat !== chatId || binding.itemId !== itemId) continue;
    if (event.type === 'link' && event.tab !== binding.tabName) continue;
    const contents = webContents.fromId(webContentsId);
    if (contents && !contents.isDestroyed()) { sendEvent(contents, event); told += 1; }
  }
  if (told === 0) deliverToOpeningPage(appId, event, { chat: chatId }, itemId);
}

/**
 * A session brought up the way a click on its row in the task list brings it, from any page of gugu — the way an agent's
 * banner brings its session up (notificationFocusSessionChannel): `showSession`, and a session's `compose`.
 */
export async function bringSessionUp(session: { sessionId: string; projectId: string; beside?: true; groupParticipantRequestId?: string }): Promise<void> {
  const [{ events }, { notificationFocusSessionChannel }] = await Promise.all([import('@main/lib/events'), import('@shared/events/appEvents')]);
  events.emit(notificationFocusSessionChannel, session);
}

/**
 * The file a claimed tab was opened for, in the shape the protocol promises:
 * relative to its session's working copy, POSIX separators — the id `gugu.files` gives it and
 * `filesChanged` reports.
 *
 * Normalised HERE rather than at each caller: the file browser hands over an
 * absolute machine path, `openSessionFile` hands over a resolved one, and a surface
 * that had to tell them apart would be doing the host's job. Measured on the real
 * app — the extension received `/Users/…/probe.sql` while the protocol said
 * relative, which is a contract the host broke, not the extension.
 *
 * A file it cannot place in the working copy stays absolute: outside it, or in a working copy on another machine. It is
 * still the file the host handed this page (`ctx.file`), and that one file is all an absolute path reaches (`app-files`).
 */
export async function workspaceRelativeFile(place: WorkspacePlace | null, filePath?: string): Promise<string | null> {
  if (!filePath) return null;
  if (!path.isAbsolute(filePath)) return filePath.split(path.sep).join('/');
  if (!place) return null;
  const { localRootOf } = await import('./app-workspace-location');
  const found = await localRootOf(place).catch(() => null);
  if (!found) return filePath;
  const { canonicalPath, inWorkingCopy } = await import('@gugu/session-core/files');
  return inWorkingCopy(found.workspaceRoot, canonicalPath(filePath)) ?? filePath;
}

/**
 * The place a link in a session's chat names in one of its working copy's files (`path#k=v&…`), for the App tab that opens
 * it — as a chat file's pill tells its page (`deliverToOpeningPage`). A session shows a file in one tab: one already open
 * on it is told now; else the page about to open it, or be moved to it, when it binds there.
 */
export async function deliverToSessionFilePage(candidate: Pick<FileOpenerCandidate, 'extensionId' | 'tabKind'>, at: FilePlace, sessionId: string, filePath: string): Promise<void> {
  const selection = windowAppSelection();
  const workspace = sessionWorkspace(sessionId);
  const file = await workspaceRelativeFile({ workspace }, filePath);
  if (selection !== windowAppSelection()) throw new Error('The account changed while opening a file link');
  if (!file) throw new Error(`${filePath} is not in this session's working copy`);
  const event = placeLink(candidate, at, file);
  const open = [...bindings].filter(([, binding]) => binding.extensionId === candidate.extensionId && binding.tabName === event.tab && binding.workspace === workspace && binding.filePath === file);
  for (const [webContentsId] of open) {
    const contents = webContents.fromId(webContentsId);
    if (contents && !contents.isDestroyed()) sendEvent(contents, event);
  }
  if (open.length === 0) deliverToOpeningPage(candidate.extensionId, event, { workspace }, file);
}
