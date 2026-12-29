import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appIdFromUrl, appPartition, isAppPartition } from '@shared/extensions/partition';
import type { WebviewAttachParams, WebviewPreferences } from '@main/core/browser/webview-security';
import { PAGE_FULLSCREEN_PREFERENCES } from '../../../../foundation/page-fullscreen';

/**
 * Admission gate for extension <webview> attachments. Deliberately separate
 * from the browser gate: relaxing that one to also admit extensions would make
 * a single predicate answer two different questions, and any later change to
 * either would silently move the other. Refs #2374.
 */

type AppAttachValidation =
  | { ok: true; extensionId: string; partition: string; url: string }
  | {
      ok: false;
      reason:
        | 'not-extension-partition'
        | 'unconfigured-extension'
        | 'not-extension-url'
        | 'cross-extension-url';
    };

/**
 * An attachment is admitted only when the partition names an extension whose
 * session has been hardened, and the page it loads belongs to that same
 * extension. Default is refusal: an unrecognised attachment never renders.
 */
export function validateAppWebviewAttach(
  params: WebviewAttachParams,
  configuredAppIds: ReadonlySet<string>,
  accountId: string | null
): AppAttachValidation {
  const partition = typeof params.partition === 'string' ? params.partition : '';
  if (!isAppPartition(partition)) return { ok: false, reason: 'not-extension-partition' };
  // Only the shown account's was hardened for this App.
  const appId = [...configuredAppIds].find((id) => partition === appPartition(id, accountId));
  if (!appId) return { ok: false, reason: 'unconfigured-extension' };

  const src = typeof params.src === 'string' ? params.src : '';
  const urlAppId = appIdFromUrl(src);
  if (!urlAppId) return { ok: false, reason: 'not-extension-url' };
  if (urlAppId !== appId) return { ok: false, reason: 'cross-extension-url' };

  return { ok: true, extensionId: appId, partition, url: src };
}

/**
 * Locks an App document's host (webview or window) to the same footing as the embedded browser: no
 * node, isolated context, OS sandbox on, web security enforced.
 *
 * `preload` is deleted rather than trusted. A preload runs with more authority
 * than the page, so which script that is must be the main process's decision;
 * a renderer-supplied path would let the renderer choose the extension's
 * powers. When the bridge lands, main sets this field itself, after this call.
 */
/**
 * Blink features an extension surface is built without. Names are Chromium's
 * runtime-enabled-feature names; a wrong one is a silent no-op, which is why the
 * hostile fixture reports whether the API is actually gone (`fs-picker`).
 */
const BLOCKED_BLINK_FEATURES = 'FileSystemAccess,FileSystemAccessLocal';

export function hardenAppDocumentPreferences(webPreferences: WebviewPreferences): void {
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.nodeIntegrationInWorker = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  // An extension that could embed its own <webview> would pick the partition:
  // naming a browser profile's would put the user's signed-in sessions inside
  // the sandbox. Nesting is not a capability any extension declared.
  webPreferences.webviewTag = false;
  // Reaching anything outside the task's own worktree is supposed to go through
  // the host's selector, so the host knows what was handed over. The File System
  // Access API is the extension's own selector: it does not pass through Electron's
  // permission handler at all (only restricted paths raise an event), and the grant
  // it produces persists in the extension's origin, invisible to the host. So the
  // capability is removed rather than denied per call — 没声明的能力就是没有.
  webPreferences.disableBlinkFeatures = [webPreferences.disableBlinkFeatures, BLOCKED_BLINK_FEATURES]
    .filter(Boolean)
    .join(',');
  delete webPreferences.preload;
  Object.assign(webPreferences, PAGE_FULLSCREEN_PREFERENCES);
}

/**
 * Whether an extension surface may navigate itself to `url`.
 *
 * Only within its own bundle. The CSP that pins code to the bundle rides
 * gugu-ext:// responses, so a top-level navigation to a declared host — which
 * the network allowlist would permit for a fetch — would land the surface on a
 * remote origin with no such header, and remote script would run in it. Fetching
 * from a declared host and *becoming* it are different acts.
 */
export function isAllowedAppNavigation(url: string, appId: string): boolean {
  return appIdFromUrl(url) === appId;
}

export function stripAppWebviewParams(params: WebviewAttachParams): void {
  delete params.preload;
}

/**
 * Where the extension bridge preload sits relative to the module that looks for it.
 *
 * ⚠️ NOT simply `join(moduleDir, …)`. Historically the attach policy was bundled, with the
 * rest of the embedded task main, into `dist-electron/taskpage/emdash-main-bridge.cjs`,
 * while the preload is a vite entry that lands beside gugu's own preload in
 * `dist-electron/` — so the policy's `__dirname` was the *sessionpage* directory and the
 * file sat one level up. Since #4865 the task main is a chunk of the same electron-main
 * build, flat in `dist-electron/`, so the sibling candidate is the one that hits today;
 * the parent candidate stays for the legacy layout.
 *
 * Reading "task main and gugu main are one bundle since the fusion" as "same
 * directory" is what broke it: the bridge was declared missing on every launch, the
 * attach was refused, and each extension rendered as a blank pane while the reason
 * went only to the main log (#2374 — the ten example extensions all looked broken;
 * the bug was this join).
 *
 * The parent is tried first because that is where the build puts it today; the
 * sibling stays a candidate so moving the preload beside this bundle keeps working.
 * Neither found is a hard failure at the call site — a missing bridge must fail
 * visibly, never hand an extension a surface with no way to talk to the host.
 */
export function appBridgePreloadCandidates(moduleDir: string): string[] {
  return [
    join(moduleDir, '..', 'extension-bridge-preload.js'),
    join(moduleDir, 'extension-bridge-preload.js'),
  ];
}

/** `exists` is injectable so the layout rule can be judged against a real directory tree. */
export function resolveAppBridgePreload(
  moduleDir: string,
  exists: (path: string) => boolean = existsSync
): string | null {
  return appBridgePreloadCandidates(moduleDir).find(exists) ?? null;
}
