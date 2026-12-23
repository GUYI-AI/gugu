import { log } from '@main/lib/logger';
import type { ExtensionDevice } from '@shared/extensions/bridge-protocol';
import { coalescedReads } from '@shared/extensions/coalesced-reads';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import type { BridgeCaller } from './app-bridge-types';
import type { SessionMachine } from './app-programs-elsewhere';

interface ReportedPane {
  paneId: string;
  focused: boolean;
  activeTab: { tabId: string; kind: string; agentId?: string; filePath?: string } | null;
}

export interface ReportedAppView {
  activeSessionId: string | null;
  activeProjectId: string | null;
  panes: readonly ReportedPane[];
}

export function sameAppView(a: ReportedAppView, b: ReportedAppView): boolean {
  if (a.activeSessionId !== b.activeSessionId || a.activeProjectId !== b.activeProjectId) return false;
  if (a.panes.length !== b.panes.length) return false;
  return a.panes.every((pane, i) => {
    const other = b.panes[i];
    if (!other) return false;
    if (pane.paneId !== other.paneId || pane.focused !== other.focused) return false;
    const l = pane.activeTab;
    const r = other.activeTab;
    if (!l || !r) return l === r;
    return (
      l.tabId === r.tabId && l.kind === r.kind && l.agentId === r.agentId && l.filePath === r.filePath
    );
  });
}

// A fresh set on every account transition, even A → B → A. Pending reads and their
// cleanup keep the old maps, so neither can touch a later visit to the same chat.
class AppWindowState {
  readonly chatsDrawnIn = new Map<string, NonNullable<BridgeCaller['drawnIn']>>();
  readonly chatsBeingRead = new Map<string, Promise<void>>();
  readonly bindingChanges = new Map<number, { previousWorkspace: string | null }>();
  readonly machines = new Map<string, SessionMachine>();
  readonly icons = new Map<string, string | null>();
  enabled: { manifest: ExtensionManifest; rootDir: string }[] | null = null;
  pickedDevices: Readonly<Record<string, ExtensionDevice>> = {};
  appView: ReportedAppView = { activeSessionId: null, activeProjectId: null, panes: [] };
  appViewAgentIds = new Map<string, string>();
  appViewNamed: Promise<void> = Promise.resolve();
  readonly pendingAgentChanges = new Set<string>();
  agentChangeFlush: ReturnType<typeof setTimeout> | null = null;
  readonly groupReads = coalescedReads((key, error) =>
    log.error(`Reading the files a revision named (${key}) failed twice; they go with its next read:`, error),
  );

  check(): void {
    if (this !== windowApps) throw new Error('The account showing this App changed');
  }
}

export let windowApps = new AppWindowState();

export function resetWindowApps(): void {
  if (windowApps.agentChangeFlush) clearTimeout(windowApps.agentChangeFlush);
  windowApps = new AppWindowState();
}
