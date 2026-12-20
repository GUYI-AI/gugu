import { browserSessionAppPagePacketChannel, browserSessionAppPageStateChannel } from '@shared/events/browserEvents';
import type { SessionAppPageControl, SessionAppPageControlResult } from '@shared/browser-session-app-page';
import { type ProjectionInputOutcome } from '@shared/extensions/projection-protocol';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { failedProjectionInput } from '../app-pages/projection-input';
import { watchRemoteProjection } from '../app-pages/projection-remote-viewer';

import type { StandaloneMenuPoint } from './standalone-context-menu';

type TaskPageViewer = Awaited<ReturnType<typeof watchRemoteProjection>> & {
  contextMenu?(sender: number, point: StandaloneMenuPoint, current: () => boolean): Promise<boolean>;
};
type Watch = { viewer: Promise<TaskPageViewer>; menuScope?: { binding: string } };
const watches = new Map<string, Watch>();

export async function watchRemoteSessionAppPage(args: { watchId: string; deviceId: string; sessionId: string }): Promise<{ success: true }> {
  return watchTaskPageConnection(args.watchId, () => watchRemoteProjection(args.deviceId, { session: args.sessionId, page: true, presentation: 1 },
    (packet) => events.emit(browserSessionAppPagePacketChannel, { watchId: args.watchId, packet }),
    (state) => events.emit(browserSessionAppPageStateChannel, { watchId: args.watchId, state })));
}

/** Local and remote task pages share the same acknowledged picture/input transport. */
export async function watchTaskPageConnection(watchId: string, connect: () => Promise<TaskPageViewer>, menuBinding?: string): Promise<{ success: true }> {
  if (typeof watchId !== 'string' || !watchId || watchId.length > 128) throw new Error('A task page watch needs an id');
  const previous = watches.get(watchId);
  // The menu may take focus and cause a reset. Keep it bound to the same tab and owner across that reset.
  const menuScope = menuBinding === undefined ? undefined
    : previous?.menuScope?.binding === menuBinding ? previous.menuScope : { binding: menuBinding };
  const viewer = (async () => {
    const old = await previous?.viewer.catch(() => undefined);
    await old?.close();
    return connect();
  })();
  const watching = { viewer, menuScope };
  watches.set(watchId, watching);
  try { await viewer; }
  catch (error) { if (watches.get(watchId) === watching) watches.delete(watchId); throw error; }
  return { success: true };
}

/** A frame shown (ack) or the person's input, with the same outcomes as a picture on this computer. */
export async function sendRemoteSessionAppPage(args: { watchId: string; packet: unknown }): Promise<ProjectionInputOutcome> {
  const watching = watches.get(args.watchId);
  if (!watching) throw new Error('This task page is not watched');
  const viewer = await watching.viewer;
  try {
    await viewer.receive(args.packet);
    return { status: 'applied' };
  } catch (error) {
    if ((args.packet as { type?: unknown } | null)?.type !== 'input') throw error;
    return failedProjectionInput(error, () => log.warn('Remote task page input failed', { error: String(error) }));
  }
}

/** The toolbar's buttons and address bar, and the tab's size, applied to the page there. */
export async function controlRemoteSessionAppPage(args: { watchId: string; control: SessionAppPageControl }): Promise<{ success: true; inspection?: Exclude<SessionAppPageControlResult, void> }> {
  const watching = watches.get(args.watchId);
  if (!watching) throw new Error('This task page is not watched');
  const inspection = await (await watching.viewer).control(args.control);
  return { success: true, ...(inspection ? { inspection } : {}) };
}

export async function showWatchedBrowserContextMenu(sender: number, args: { watchId: string; point: StandaloneMenuPoint }): Promise<boolean> {
  const watching = watches.get(args.watchId);
  if (!watching) return false;
  const current = () => {
    const active = watches.get(args.watchId);
    return active === watching || (watching.menuScope !== undefined && active?.menuScope === watching.menuScope);
  };
  const viewer = await watching.viewer;
  return watches.get(args.watchId) === watching && (await viewer.contextMenu?.(sender, args.point, current) ?? false);
}

export function unwatchRemoteSessionAppPage(watchId: string): boolean {
  const watching = watches.get(watchId);
  if (!watching) return false;
  watches.delete(watchId);
  void watching.viewer.then(viewer => viewer.close()).catch(() => undefined);
  return true;
}
