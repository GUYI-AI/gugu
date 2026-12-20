import type { ComputerPaneTab } from '@shared/events/appEvents';
import { parseExtensionTabKind } from '@shared/extensions/manifest';
import type { StagedAppTab } from '@renderer/features/apps/app-agent-stage';
import type { SessionPaneTab } from '@gugu/session-core/session-record/contract';
import { browserSessionStore } from '@renderer/features/browser/browser-session-store';
import { rpc } from '@renderer/lib/ipc';
import { asProvisioned, getSessionPageStore } from './session-selectors';
import type { PaneStore } from '@renderer/features/tabs/pane-store';
import { fileBaseName } from './workspace-path';
import { CHAT_TAB_KINDS } from '../view/session-pane-policy';

type Pane = Pick<PaneStore, 'entries' | '_resources' | 'requestCloseTabs'>;
type Layout = { groups: readonly { paneId?: string; pane: Pane }[]; windowPanes: ReadonlyMap<string, { pane: Pane }>; closingPaneId?: string };
/** A pane whose last tab closed still holds it while it moves off the screen: that tab is closed. */
const panesOf = (layout: Layout) => [...layout.groups.filter(({ paneId }) => !paneId || paneId !== layout.closingPaneId), ...layout.windowPanes.values()].map(({ pane }) => pane);
const isConversation = (kind: string) => CHAT_TAB_KINDS.has(kind) || kind === 'side-chat';

export function readSessionPaneTabs(projectId: string, sessionId: string): SessionPaneTab[] {
  const view = asProvisioned(getSessionPageStore(projectId, sessionId))?.viewModel;
  if (!view) throw new Error('target session pane is unavailable');
  return sessionPaneTabs(view.paneLayout);
}

export function sessionPaneTabs(layout: Layout): SessionPaneTab[] {
  return panesOf(layout).flatMap((pane) => [...pane.entries.values()].map((entry) => {
    const resource = pane._resources.get(entry.tabId) as {
      title?: string;
      session?: { title?: string; currentUrl?: string };
      store?: { data?: { title?: string } };
      terminal?: { data: { name?: string } };
    } | undefined;
    const state = entry.state as { path?: string; filePath?: string; title?: string };
    const path = state.path ?? state.filePath;
    const title = resource?.title || resource?.session?.title || resource?.session?.currentUrl
      || resource?.store?.data?.title || resource?.terminal?.data.name
      || state.title || (path ? fileBaseName(path) : undefined) || entry.kind;
    return { tab_id: entry.tabId, title, kind: entry.kind, closable: !isConversation(entry.kind) };
  }));
}

/** The tab showing this browser page, if it is still open. */
export function browserTabId(layout: Layout, browserId: string): string | undefined {
  for (const pane of panesOf(layout)) {
    for (const entry of pane.entries.values()) {
      if (entry.kind === 'browser' && (pane._resources.get(entry.tabId) as { browserId?: string } | undefined)?.browserId === browserId) return entry.tabId;
    }
  }
  return undefined;
}

export async function closeSessionPaneTab(layout: Layout, tabId: string) {
  const pane = panesOf(layout).find((candidate) => candidate.entries.has(tabId));
  if (!pane) throw new Error('No open tab with this id in this task.');
  const entry = pane.entries.get(tabId)!;
  if (isConversation(entry.kind)) throw new Error('The conversation tab cannot be closed.');
  await pane.requestCloseTabs([tabId]);
  return { closed: !panesOf(layout).some((candidate) => candidate.entries.has(tabId)), tabs: sessionPaneTabs(layout) };
}

/** Bring back the page of a browser tab whose surface is not drawn now, where it was and in its own login. */
export async function wakeBrowserPage({ scope, scopeId, browserId }: ComputerPaneTab): Promise<void> {
  const page = browserId ? browserSessionStore.getSession(browserId) : undefined;
  if (!page) return;
  const identity = { browserId: page.browserId, partition: page.partition };
  const conversation = scope === 'session' ? { kind: scope, sessionId: scopeId } : { kind: scope, chatId: scopeId };
  const registration = await rpc.browser.registerSession({ ...identity, conversation });
  if (!registration.success) throw new Error(registration.error);
  const opened = await rpc.browser.ensureAgentPage({ ...identity, url: page.currentUrl });
  if (!opened.success) throw new Error(opened.error);
}

/** Existing pane state only: no open/restore and no side effects when the requested session is not resident. */
export function computerSessionTabs(projectId: string, sessionId: string): (ComputerPaneTab & { pane: Pane; app?: StagedAppTab })[] {
  const view = asProvisioned(getSessionPageStore(projectId, sessionId))?.viewModel;
  if (!view) return [];
  const layout = view.paneLayout;
  const byId = new Map(sessionPaneTabs(layout).map(row => [row.tab_id, row.title]));
  return panesOf(layout).flatMap(pane => [...pane.entries.values()].flatMap((entry): ReturnType<typeof computerSessionTabs> => {
    const tabId = entry.tabId;
    const title = byId.get(tabId) ?? entry.kind;
    const tab = { pane, scope: 'session' as const, scopeId: sessionId, tabId, title };
    if (entry.kind === 'browser') {
      const state = entry.state as { browserId?: string };
      return [{ ...tab, kind: 'browser' as const, browserId: state.browserId }];
    }
    if (parseExtensionTabKind(entry.kind)) {
      const { filePath, byHost, phone, perSession } = (entry.state ?? {}) as Partial<StagedAppTab>;
      return [{ ...tab, kind: 'app' as const, phone: phone === true, app: { tabKind: entry.kind, slot: tabId, sessionId, filePath, byHost, phone, perSession } }];
    }
    const state = entry.state as { path?: string; filePath?: string };
    return state.path || state.filePath ? [{ ...tab, kind: 'file' as const }] : [];
  }));
}
