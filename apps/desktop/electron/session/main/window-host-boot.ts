// @@@window-host — the window boots no session host:
// it answers only the requests account-process-routes.ts gives the window (its dialogs, shell, clipboard, windows, web
// views, port forwards, previews). Everything else the page asks goes to the account's process over the local link.
import { BrowserWindow, MessageChannelMain, type IpcMain } from 'electron';
import { registerRPCRouter } from '@shared/lib/ipc/rpc';
import { NAMESPACE_ROUTES, windowChannels, type ChannelSide, type RoutedNamespace } from '@shared/lib/ipc/account-process-routes';
import { setupPreviewProtocol } from './core/files/preview-protocol';
import { createElectronHostIpc, setHostIpc } from './lib/host-ipc';
import { registerAppBridge, unbindAppSurfaces } from './core/apps/app-bridge';
import { installAppBridgeRelay } from './core/apps/app-bridge-relay';
import { endBanners } from './core/apps/app-notifications';
import { selectWindowApps } from './core/apps/apps-root';
import { stopAllAppBackgrounds } from './core/apps/app-background';
import { releaseAppSession } from './core/apps/app-session';
import { configuredAppIds } from './core/app-pages/partitions';
import { renameBrowserPartitionDirs } from './core/browser/browser-partition-cleanup';
import { takeBack } from './core/lent-to-account';
import { closePortForwards } from './core/pty/direct-terminal/port-forward-controller';
import { rpcRouter } from './rpc';

type RouterTree = Record<string, Record<string, unknown>>;

/** A row for every procedure of the routed namespaces: a procedure added to one of them does not compile without its side. */
const routesOfRouter: { readonly [Namespace in RoutedNamespace]: { readonly [Procedure in keyof (typeof rpcRouter)[Namespace]]: ChannelSide } } =
  NAMESPACE_ROUTES;

/** The procedures of `router` at `channels`, in the router's shape; a channel naming no procedure throws. */
export function windowRouter(router: object, channels: readonly string[]): RouterTree {
  const picked: RouterTree = {};
  for (const channel of channels) {
    const path = channel.split('.');
    let source: unknown = router;
    for (const key of path) source = source && typeof source === 'object' ? (source as Record<string, unknown>)[key] : undefined;
    if (typeof source !== 'function') throw new Error(`${channel} names no procedure of the session host's router`);
    let target: Record<string, unknown> = picked;
    for (const key of path.slice(0, -1)) target = (target[key] ??= {}) as Record<string, unknown>;
    target[path[path.length - 1]!] = source;
  }
  return picked;
}

// A new account must activate its own installed bundle and grants before its first page can attach.
export function setWindowAppAccount(accountId: string | null): void {
  if (!selectWindowApps(accountId)) return;
  endBanners();
  takeBack();
  closePortForwards();
  for (const id of configuredAppIds()) {
    unbindAppSurfaces(id);
    releaseAppSession(id);
  }
  stopAllAppBackgrounds();
}

export function bootWindowHost(ipcMain: IpcMain): void {
  const hostIpc = createElectronHostIpc({ ipcMain, BrowserWindow, MessageChannelMain });
  setHostIpc(hostIpc);
  // The window's pages save in the built-in browser's partitions: their folders take their names before any opens.
  renameBrowserPartitionDirs();
  // files:read serves verified bytes to this window at a preview URL. There is no session boot here.
  setupPreviewProtocol();
  installAppBridgeRelay();
  registerAppBridge();
  registerRPCRouter(windowRouter(rpcRouter, windowChannels(routesOfRouter)), hostIpc.ipcMain);
}
