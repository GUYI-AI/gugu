import { reaction } from 'mobx';
import { browserDiagnosticsStore } from '@renderer/features/browser/browser-diagnostics-store';
import { browserSessionStore } from '@renderer/features/browser/browser-session-store';
import type { TabEntry, TabHandle, TabResource } from '@renderer/features/tabs/core/tab-provider';
import { events, rpc } from '@renderer/lib/ipc';
import type { BrowserSessionSnapshot } from '@shared/browser';
import { browserOpenInNewTabChannel, browserPageEventChannel } from '@shared/events/browserEvents';
import { fileUrlToMachinePath } from '@shared/preview/remote-page-url';
import { watchWorkspacePath } from '@renderer/features/sessions/workspace-backend/watch-directory';
import { browserControlsRegistry } from './browser-controls-registry';
import type { WorkspaceBrowserAttachment } from '@renderer/features/sessions/workspace-backend/workspace-browser-backend';
import type { BrowserState } from './browser-tab-provider';

/**
 * Domain resource for a single open browser tab.
 *
 * On construction, restores the browser session if needed (from snapshot).
 * On dispose, clears diagnostics, removes the session, and unregisters from RPC.
 *
 * Subscribes to the open-in-new-tab event and opens a sibling browser tab via
 * handle.open('browser', { initialUrl }).
 *
 * Maintains a MobX reaction to keep entry.state.session current so that
 * snapshots always reflect the live URL/title — no `getSerializablePayload` needed.
 */
export class BrowserTabResource implements TabResource {
  readonly browserId: string;
  readonly workspaceStart: boolean;
  private readonly _unsubscribeOpenInNewTab: () => void;
  private readonly _disposeSessionSync: () => void;
  private readonly _unsubscribePageState: () => void;
  private readonly _stopLiveReload: () => void;
  private _releasePage: () => void = () => {};
  /** 会话在别的机器上时,那台机器的那一半(端口转发 / 网页预览 / ssh 提问);这台电脑 = null。 */
  readonly attachment: WorkspaceBrowserAttachment | null;

  constructor(
    entry: TabEntry<BrowserState>,
    handle: TabHandle,
    attach?: (browserId: string) => WorkspaceBrowserAttachment | null,
    workspace?: { projectId: string; workspaceId: string }
  ) {
    const payload = entry.state;
    this.browserId = payload.browserId;
    this.workspaceStart = payload.workspaceStart === true;

    // Restore the session if it doesn't exist yet (snapshot restore path).
    // On fresh open, the session was already created in onBeforeOpen().
    if (!browserSessionStore.getSession(payload.browserId)) {
      browserSessionStore.restoreSession(payload.session, undefined);
    }
    this.attachment = attach?.(this.browserId) ?? null;
    // An agent may bring back this page while its React surface is unmounted. Persist navigation from the
    // page itself, so switching back or the next restoration cannot reload an obsolete saved URL.
    this._unsubscribePageState = events.on(browserPageEventChannel, (event) => {
      if (event.browserId !== this.browserId) return;
      if (event.type === 'closed') { void handle.close({ force: true }); return; }
      if (!['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-stop-loading'].includes(event.type)) return;
      browserSessionStore.updateSession(this.browserId, {
        currentUrl: event.state.url,
        title: event.state.title,
        // Chrome may finish between a stalled view being released and the user retrying.
        ...(event.type === 'did-stop-loading' ? { isLoading: false } : {}),
        canGoBack: event.state.canGoBack,
        canGoForward: event.state.canGoForward,
      });
    });

    // Subscribe to open-in-new-tab requests for this browser.
    this._unsubscribeOpenInNewTab = events.on(
      browserOpenInNewTabChannel,
      ({ sourceBrowserId, url, browserId }: { sourceBrowserId: string; url: string; browserId?: string }) => {
        if (sourceBrowserId !== this.browserId) return;
        // A page this one opened (browserId) stays in this tab's browser profile: it already runs in its partition.
        const opened = browserId ? { browserId, profileId: browserSessionStore.getSession(this.browserId)?.profileId } : {};
        handle.open('browser', { initialUrl: url, ...opened }, { intent: 'newTab' });
      }
    );

    // Navigation replaces the lease on the page itself. Loading a file at the top of a home folder never watches it recursively.
    this._stopLiveReload = workspace
      ? reaction(
          () => browserSessionStore.getSession(this.browserId)?.currentUrl ?? '',
          url => {
            this._releasePage();
            const page = url.startsWith('file:') ? fileUrlToMachinePath(url) : null;
            this._releasePage = page ? watchWorkspacePath(workspace.projectId, workspace.workspaceId, page,
              () => browserControlsRegistry.get(this.browserId)?.adapter?.reload()) : () => {};
          },
          { fireImmediately: true }
        )
      : () => {};

    // Keep entry.state.session in sync with the live session store so that
    // snapshots captured from entry.state always reflect the current URL/title.
    this._disposeSessionSync = reaction(
      () => browserSessionStore.getSnapshot(this.browserId),
      (liveSession) => {
        if (liveSession) {
          entry.state = { ...entry.state, session: liveSession };
        }
      }
    );
  }

  dispose(): void {
    this.attachment?.dispose();
    this._stopLiveReload();
    this._releasePage();
    this._unsubscribeOpenInNewTab();
    this._disposeSessionSync();
    this._unsubscribePageState();
    browserDiagnosticsStore.clearBrowser(this.browserId);
    browserSessionStore.removeSession(this.browserId);
    void rpc.browser.unregisterSession(this.browserId);
  }

  /** Current live session snapshot (for display). */
  get session(): BrowserSessionSnapshot | undefined {
    return browserSessionStore.getSession(this.browserId);
  }
}
