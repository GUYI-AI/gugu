import * as path from 'node:path';
import { folderBytes } from '@main/core/extensions/extension-data';
import { claimBeforeRequest, releaseBeforeRequest } from '@main/core/shared/before-request';
import { session, webContents, type Session } from 'electron';
import { log } from '@main/lib/logger';
import { applyEmbeddedPagePermissions } from '@main/core/shared/embedded-page-permissions';
import { appPartition } from '@shared/extensions/partition';
import {
  applyAppCorsGrant,
  decideAppRequest,
  appCorsRequest,
  type AppCorsRequest,
} from './extension-network-policy';
import {
  setupAppProtocol,
  teardownAppProtocol,
  type AppBundle,
} from './extension-protocol';

/**
 * The session behind one extension's sandbox: its own partition, its own
 * storage, and a network layer that only lets through the hosts its manifest
 * declared. A page cannot lift this — unlike the CSP it is served with, which
 * exists so the author sees the same rule as an error rather than a silence.
 * Refs #2374.
 */

type ConfiguredApp = {
  session: Session;
  /**
   * Replaced whenever the extension is reinstalled, upgraded, or its grants
   * change. Everything below reads it live rather than capturing it, so a
   * session that outlives one version does not keep enforcing that version's
   * rules or serving its files.
   */
  bundle: AppBundle;
};

const configured = new Map<string, ConfiguredApp>();

/**
 * Returns the session for an extension, hardening it exactly once per
 * partition. Call again after its granted hosts change: the new list replaces
 * the old one on the live session.
 */
export function configureAppSession(bundle: AppBundle): Session {
  const { extensionId } = bundle;
  const existing = configured.get(extensionId);
  if (existing) {
    existing.bundle = bundle;
    return existing.session;
  }

  const partition = appPartition(extensionId);
  const ses = session.fromPartition(partition);
  const entry: ConfiguredApp = { session: ses, bundle };
  configured.set(extensionId, entry);

  // Serving the bundle is per-session: a handler on the default session would
  // never be consulted by a webview running on this partition.
  setupAppProtocol(ses, () => entry.bundle);

  claimBeforeRequest(ses, 'extension-session', (details, callback) => {
    const decision = decideAppRequest(details.url, entry.bundle.networkHosts, entry.bundle.declaredHosts);
    if (decision.allowed) {
      callback({ cancel: false });
      return;
    }
    log.warn('Blocked extension network request', {
      extensionId,
      reason: decision.reason,
      url: redactUrl(details.url),
    });
    callback({ cancel: true });
  });

  const corsRequests = new Map<number, AppCorsRequest>();

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const corsRequest = appCorsRequest(details.requestHeaders, extensionId);
    if (corsRequest) corsRequests.set(details.id, corsRequest);
    else corsRequests.delete(details.id);
    callback({ requestHeaders: details.requestHeaders });
  });

  ses.webRequest.onHeadersReceived((details, callback) => {
    const corsRequest = corsRequests.get(details.id);
    corsRequests.delete(details.id);
    if (!corsRequest || !details.responseHeaders) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    callback({ responseHeaders: applyAppCorsGrant(details.responseHeaders, corsRequest) });
  });

  ses.webRequest.onCompleted((details) => corsRequests.delete(details.id));
  ses.webRequest.onErrorOccurred((details) => corsRequests.delete(details.id));

  applyEmbeddedPagePermissions(ses, (permission) =>
    log.debug('Denied extension permission request', { extensionId, permission })
  );

  return ses;
}

/** Partitions hardened in this run — the attach gate admits no others. */
export function configuredAppIds(): ReadonlySet<string> {
  return new Set(configured.keys());
}

/**
 * The extension a webContents belongs to, by session identity rather than by
 * URL: a webContents reports its session the moment it attaches, while its URL
 * may still be empty that early.
 */
export function appIdForSession(candidate: Session): string | null {
  for (const [appId, entry] of configured) {
    if (entry.session === candidate) return appId;
  }
  return null;
}

/**
 * Drops an uninstalled extension's storage. Uninstalling removes the bundle;
 * leaving its cookies and localStorage behind would mean a reinstall silently
 * inherits state the user believed they had removed.
 */
export async function clearAppSessionData(appId: string): Promise<void> {
  const entry = configured.get(appId);
  const ses = entry?.session ?? session.fromPartition(appPartition(appId));
  configured.delete(appId);
  // The session object outlives this call — fromPartition hands the same one
  // back on reinstall — so the handler has to come off with the entry it reads.
  // Left registered, it would keep serving the uninstalled bundle's directory
  // and CSP to whatever gets installed next.
  teardownAppProtocol(ses);
  releaseBeforeRequest(ses);
  await ses.clearStorageData();
  await ses.clearCache();
}

/** Where a session's folder holds what a page saved. The rest is Chromium's own (caches, quota and network state), and clearing makes that grow. */
const SESSION_SAVED = ['Local Storage', 'IndexedDB', 'File System', 'Service Worker/CacheStorage'];

/** What Chromium's bookkeeping leaves in those folders once they are empty: below this, a page saved nothing. */
const SESSION_EMPTY_BYTES = 4096;

/** What an App keeps in browser storage (localStorage, IndexedDB and the like), in bytes. */
export async function appSessionBytes(appId: string): Promise<number> {
  const folder = (configured.get(appId)?.session ?? session.fromPartition(appPartition(appId))).getStoragePath();
  if (!folder) return 0;
  const sizes = await Promise.all(SESSION_SAVED.map((name) => folderBytes(path.join(folder, name))));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return total < SESSION_EMPTY_BYTES ? 0 : total;
}

/**
 * Empties an App's browser storage, which stays installed: its protocol handler and partition stay. A page still showing (a card in
 * a message) leaves before the storage goes and comes back after: left running, or only reloaded afterwards, it wrote what it held in
 * memory straight back (6 of 6 on a real card). Uninstalling is `clearExtensionSessionData`.
 */
export async function clearAppStorage(appId: string): Promise<void> {
  const ses = configured.get(appId)?.session ?? session.fromPartition(appPartition(appId));
  const pages = webContents.getAllWebContents().filter((contents) => contents.session === ses && !contents.isDestroyed()).map((contents) => ({ contents, url: contents.getURL() }));
  await Promise.all(pages.map(({ contents }) => contents.loadURL('about:blank')));
  try {
    await ses.clearStorageData();
    await ses.clearCache();
  } finally {
    await Promise.all(pages.filter(({ contents }) => !contents.isDestroyed()).map(({ contents, url }) => contents.loadURL(url)));
  }
}

/** Whether this extension's session was hardened in this run. */
export function isAppSessionConfigured(appId: string): boolean {
  return configured.has(appId);
}

/**
 * Reloads every open surface of one extension.
 *
 * The request filter is live — it reads the current grant list per request — but
 * the CSP is not: it is a response header, stamped when the document loaded. So
 * after a grant changes, an already-open surface keeps a header naming a host
 * the session now blocks, which is the header/enforcement disagreement this
 * design exists to avoid. Reloading is what makes the two agree again; the
 * surface has to re-render anyway, since what it was reading just went away.
 */
export function reloadAppSurfaces(appId: string): void {
  const entry = configured.get(appId);
  if (!entry) return;
  for (const contents of webContents.getAllWebContents()) {
    if (contents.session !== entry.session || contents.isDestroyed()) continue;
    contents.reloadIgnoringCache();
  }
}

/** Query strings can carry search terms and tokens; the host and path are enough to debug with. */
function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '<unparsable>';
  }
}
