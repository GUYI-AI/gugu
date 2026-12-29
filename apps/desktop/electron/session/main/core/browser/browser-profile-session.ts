import { existsSync } from 'node:fs';
import { basename, join, parse } from 'node:path';
import { app, session, type DownloadItem, type Session, type WebContents } from 'electron';
import { defaultDownloadPath } from '@main/core/download-path';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { setupBrowserPreviewProtocol } from '@main/core/files/preview-protocol';
import { applyEmbeddedPagePermissions } from '@main/core/shared/embedded-page-permissions';
import type { AppSettings } from '@shared/core/app-settings';
import { browserDownloadFailedChannel } from '@shared/events/browserEvents';
import {
  applyLocalDevelopmentCorsRelaxation,
  localDevelopmentCorsRelaxationRequest,
  type BrowserCorsRelaxationRequest,
} from './browser-cors-relaxation';
import { browserWebContentsRegistry } from './browser-webcontents-registry';
import { installRemoteLoopbackRequests } from './remote-loopback-requests';
import { askRemotePerson, remotePersonActs } from './page-remote-hand';
import {
  firefoxUserAgent,
  isGoogleAuthUrl,
  stripEmbeddedBrowserTokens,
} from './browser-user-agent';

const configuredPartitions = new Set<string>();
let relaxCorsForLocalDevelopment = false;

export function setBrowserCorsRelaxationSettings(browser: AppSettings['browser']): void {
  relaxCorsForLocalDevelopment = browser.relaxCorsForLocalhost;
}

/** Tells the person once when a download stops short, whether or not Electron would let it resume. */
function reportFailedDownload(item: DownloadItem): void {
  let told = false;
  const check = (_event: unknown, state: string) => {
    if (state !== 'interrupted' || told) return;
    told = true;
    events.emit(browserDownloadFailedChannel, { filename: item.getFilename() });
  };
  item.on('updated', check);
  item.once('done', check);
}

/** Asked for from another computer (@@@remote-hand): no box to choose where opens here, it goes into this one's downloads. */
function saveForRemotePerson(item: DownloadItem, contents: WebContents): void {
  if (!remotePersonActs(contents)) return;
  const { dir, name, ext } = parse(defaultDownloadPath(item.getFilename()));
  let path = join(dir, name + ext);
  for (let n = 1; existsSync(path); n++) path = join(dir, `${name} (${n})${ext}`);
  if (askRemotePerson(contents, { kind: 'download', name: basename(path) })) item.setSavePath(path);
}

/**
 * Returns the session for a browser partition, applying profile-wide hardening
 * exactly once per partition: deny-by-default permissions, an embedded-browser
 * user agent without Electron tokens, and a Firefox user agent on Google auth
 * hosts so third-party "Sign in with Google" flows are not rejected.
 */
export function configureBrowserProfileSession(partition: string): Session {
  const ses = session.fromPartition(partition);
  if (configuredPartitions.has(partition)) return ses;
  configuredPartitions.add(partition);

  ses.setUserAgent(stripEmbeddedBrowserTokens(ses.getUserAgent(), app.getName()));
  ses.on('will-download', (_event, item, contents) => {
    saveForRemotePerson(item, contents);
    reportFailedDownload(item);
  });
  // #6264 别的机器上会话做出来的网页在这个分区里以 `gugu-preview://` 加载(见 preview-protocol.ts)。
  setupBrowserPreviewProtocol(ses);
  // #6264 别的机器上会话的浏览器页签:页面里的 localhost 请求到那台机器(remote-loopback-requests.ts)。
  installRemoteLoopbackRequests(
    ses,
    (id) => browserWebContentsRegistry.browserIdFor(id),
    (message, fields) => log.warn(message, fields)
  );

  const corsRequests = new Map<number, BrowserCorsRelaxationRequest>();

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    if (isGoogleAuthUrl(details.url)) {
      details.requestHeaders['User-Agent'] = firefoxUserAgent();
    }

    const corsRequest = relaxCorsForLocalDevelopment
      ? localDevelopmentCorsRelaxationRequest(details.requestHeaders)
      : null;
    if (corsRequest) corsRequests.set(details.id, corsRequest);
    else corsRequests.delete(details.id);

    callback({ requestHeaders: details.requestHeaders });
  });

  ses.webRequest.onHeadersReceived((details, callback) => {
    const corsRequest = corsRequests.get(details.id);
    corsRequests.delete(details.id);
    if (!relaxCorsForLocalDevelopment || !corsRequest || !details.responseHeaders) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }

    callback({
      responseHeaders: applyLocalDevelopmentCorsRelaxation(details.responseHeaders, corsRequest),
    });
  });

  ses.webRequest.onCompleted((details) => {
    corsRequests.delete(details.id);
  });
  ses.webRequest.onErrorOccurred((details) => {
    corsRequests.delete(details.id);
  });

  // The in-app browser holds logged-in sessions: it must not become a side
  // channel into device capabilities.
  applyEmbeddedPagePermissions(ses, (permission) =>
    log.debug('Denied browser permission request', { permission })
  );

  return ses;
}
