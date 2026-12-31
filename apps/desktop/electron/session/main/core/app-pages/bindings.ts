import { BrowserWindow, webContents } from 'electron';
import { workspaceSession, type AppWhere, type PreparedChatFile } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionOperator, ExtensionSurfaceMetrics } from '@shared/extensions/bridge-protocol';
import type { AppHostAction, AppHostActionResult, PageExitCommand } from '@shared/extensions/host-actions';
import { log } from '@main/lib/logger';
import { requireHost } from './bridge-host';

/** What the host knows about one live extension surface. */
export interface SurfaceBinding {
  opening?: PreparedChatFile;
  extensionId: string;
  /**
   * Where this surface is (真源原则 13), the one shape every host keeps (`AppWhere`): the working copy it works on — a
   * session's (`session:<id>`, a session's tab) or a group's folder (`folder:<device>/<path>`, a page opened on a file of it)
   * — and the conversation it is in: a group, a topic, a private chat; in a session's tab, the person's private chat with
   * that session's agent. Facts for `getContext().workspace`, never a target a call falls back on. What the page sends into
   * (a draft, a cite, a Send) goes to `conversation`, where it is drawn.
   */
  workspace: string | null;
  conversation: string | null;
  /**
   * The chat whose files and members the page reads (`surfaceResourceChat`): the conversation itself, or a topic's group.
   * `getContext().chat`, file places, members and folders are its.
   */
  resourceChat: string | null;
  widget?: AppWhere['widget'];
  tabId: string;
  viewState?: Record<string, unknown>;
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean };
  /**
   * #6387 Which of the extension's declared tabs this surface draws. A banner a tab
   * posts opens this tab on click — `tabId` alone is a runtime handle and says nothing
   * about which page it is.
   */
  tabName: string;
  /**
   * The working-copy file (relative to its session's, POSIX) this tab was opened for, when it was opened because the
   * extension claimed that file type. Recorded from the bind call, which the HOST makes — the surface never sends it and
   * cannot change it. With `itemId`, the one file it may open without a capability (`ctx.file`).
   */
  filePath: string | null;
  /**
   * A person opened `filePath`, named absolute, from the host's UI (`@@@outside-file`): its machine lets the page read it,
   * read-only, even outside its working copy. Not for the host opening it for an App, nor a page an agent works.
   */
  personOpened?: true;
  /** The chat file the host handed this surface (`ctx.file`). */
  itemId: string | null;
  /**
   * The renderer that embeds this surface — a <webview>'s `hostWebContents`.
   *
   * Recorded rather than looked up globally: host actions have to land on the
   * window that is actually showing this tab, and "the main window" is a guess
   * that goes wrong the moment there is more than one.
   */
  embedderId: number | null;
  /** The page itself (its webContents id): what the host draws for it goes in the window `embedderId` is. */
  pageId: number;
  /** Who is working this page (`getContext().operator`): the person for every page the host draws. */
  operator: ExtensionOperator;
  metrics: ExtensionSurfaceMetrics;
  modal?: { id: string; data?: unknown };
  surface?: { id: string; data?: unknown; decorative?: boolean };
  /** What this document reported (`gugu.reportError`, its uncaught errors), not yet read by an agent working it. */
  reports: string[];
}

export interface AppSurfaceCaller {
  extensionId: string;
  kind: 'page' | 'background' | 'program';
  /** A page's binding; null for the background page and a program. */
  binding: SurfaceBinding | null;
  /** Its id with the file relay: a page's webContents id, a program's own (negative). */
  pageId: number;
}

export const bindings = new Map<number, SurfaceBinding>();
const REPORTS_MAX = 50;

/** Native embedding uses only the host's live binding and host-measured surface bounds. */
export function appPagePresentation(caller: AppSurfaceCaller) {
  const binding = bindings.get(caller.pageId);
  const contents = webContents.fromId(caller.pageId);
  if (caller.kind !== 'page' || !binding || caller.binding !== binding || !contents || contents.isDestroyed()
    || binding.extensionId !== caller.extensionId || !workspaceSession(binding) || binding.embedderId === null
    || !Number.isFinite(binding.metrics.x) || !Number.isFinite(binding.metrics.y)) throw new Error('The App has no current native task surface');
  const embedder = webContents.fromId(binding.embedderId);
  if (!embedder || embedder.isDestroyed()) throw new Error('The App host window closed');
  return { embedder, metrics: binding.metrics, scale: contents.getZoomFactor() / embedder.getZoomFactor() };
}

/**
 * What a page says about itself (title / badge / error) goes to the window that draws it — a task's tab or a group's
 * slot alike; the renderer keeps it by page. A page drawn nowhere has no header: the call succeeds.
 * It lasts as long as the document that said it: see `newDocument`.
 */
export async function sayAboutPage(binding: SurfaceBinding, action: AppHostAction): Promise<void> {
  if (binding.embedderId !== null) await deliver(binding, action);
}

/** What a page, the background page or a program reports (`gugu.reportError`, or the host for it) — the one way it goes. */
export async function reportFrom(caller: AppSurfaceCaller, message: string, level: 'error' | 'hint'): Promise<void> {
  // Any context may report (摩擦单 F13). A page's stay with it while its document lives, for the agent that works it
  // (`getLogs`): most of them come as it loads, before anyone borrows it. A hint (F62) is for the App's author only.
  log.warn('Extension reported an error', { extensionId: caller.extensionId, chatId: caller.binding?.conversation ?? null, message });
  if (caller.binding) caller.binding.reports = [...caller.binding.reports, `${level}: ${message}`].slice(-REPORTS_MAX);
  // Its tab or slot says the App has an error (摩擦单 F63), without stopping anyone.
  if (level === 'error' && caller.binding) await sayAboutPage(caller.binding, { kind: 'reportError', message });
}

/**
 * An App page tried to go somewhere else (统筹 06:52, as L9 does on the phone): it stays where it is — `will-navigate`
 * keeps it on its own `gugu-ext://<id>` — and now its author hears why, as an error the page reported itself: the App's
 * reports, its slot's red dot. A link out opens with `gugu.openBrowserTab`.
 */
export function reportBlockedNavigation(webContentsId: number, url: string): void {
  const binding = bindings.get(webContentsId);
  if (!binding) return;
  let where = url;
  try {
    where = new URL(url).origin;
  } catch {
    // Not a URL at all: said as it was written.
  }
  const message = `This page stays on its own origin: going to ${where} was stopped. Open links with gugu.openBrowserTab(url).`;
  void reportFrom({ extensionId: binding.extensionId, kind: 'page', binding, pageId: webContentsId }, message, 'error').catch(() => undefined);
}

/** Native guest shortcuts use the same host-stamped own-tab action as navigation.go. */
export async function forwardSurfaceNavigation(webContentsId: number, delta: -1 | 1): Promise<void> {
  const binding = bindings.get(webContentsId);
  if (!binding || binding.modal || binding.widget || binding.embedderId === null) return;
  await deliver(binding, { kind: 'navigateTab', delta });
}

/** A key that leads out of the page: the interface has the regions and the message box. */
export async function forwardPageExit(webContentsId: number, command: PageExitCommand): Promise<void> {
  const binding = bindings.get(webContentsId);
  if (!binding || binding.modal || binding.widget || binding.embedderId === null) return;
  // The page is a native view: what the window focuses in its own document gets no keys while the page holds them.
  // A page without them, or in a window behind another (keys sent from another computer or by an agent), takes nothing:
  // focusing can bring the app forward.
  const page = webContents.fromId(webContentsId), embedder = webContents.fromId(binding.embedderId);
  if (page?.isFocused() && embedder && !embedder.isDestroyed() && BrowserWindow.fromWebContents(embedder)?.isFocused()) embedder.focus();
  await deliver(binding, { kind: 'leavePage', command });
}

/** Sends one action to the renderer that draws this surface: a tab of a task, or a slot in no task (`sessionId` null). */
export function deliver(binding: SurfaceBinding, action: AppHostAction): Promise<AppHostActionResult> {
  return requireHost().deliver(
    {
      extensionId: binding.extensionId,
      sessionId: workspaceSession(binding),
      tabId: binding.tabId,
      pageId: binding.pageId,
      chatId: binding.conversation,
      embedderId: binding.embedderId,
    },
    action
  );
}
