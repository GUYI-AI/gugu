import { webContents, type Session } from 'electron';
import { workspaceSession, type AppWhere, type PreparedChatFile } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionOperator, ExtensionSurfaceMetrics } from '@shared/extensions/bridge-protocol';
import { log } from '@main/lib/logger';
import type { ExtensionHostAction, ExtensionHostActionOrigin, ExtensionHostActionResult } from '@shared/extensions/host-actions';

/**
 * Host callbacks the bridge needs but must not implement itself.
 *
 * Renaming a tab, badging it, opening a browser tab and delivering a message
 * are all things the **host** does; the bridge only decides whether the ask is
 * allowed. Keeping them injected is what stops this module from reaching into
 * the tab store and the conversation store, and is why it stays unit-testable
 * without Electron.
 */
export interface ExtensionBridgeHost {
  /**
   * Hands one allowed action to whoever draws it. Throws if it cannot be
   * delivered — a surface that asked for something and got silence would have
   * no way to tell "done" from "went nowhere".
   */
  deliver(
    origin: ExtensionHostActionOrigin & { embedderId: number | null },
    action: ExtensionHostAction
  ): Promise<ExtensionHostActionResult>;
  /**
   * Host-side facts main cannot compute on its own (language, theme) plus the
   * window state it can (fullscreen), read together so one call answers「用户此刻
   * 看到的是什么样子」.
   */
  presentation(): {
    locale: string;
    themeMode: 'light' | 'dark';
    /** The person's color theme, when one is on (`ExtensionHostContext.themeColors`). */
    themeColors?: Readonly<Record<string, string>>;
    fullscreen: boolean;
    /**
     * Whether gugu's window is in the foreground.
     *
     * Sits with `fullscreen`, not with the renderer's report, for the reason
     * `ExtensionSurfaceMetrics` already states: it is a window fact main reads
     * directly, and a second reporter would mean one truth with two sources.
     */
    windowFocused: boolean;
  };
  /**
   * The signed-in account's own 咕咕号, for a person's page (`operator.guguNumber`): `undefined` while it is still being
   * looked up, `null` when the account has none or the lookup failed. A change is announced as a presentation change.
   */
  selfGuguNumber(): number | null | undefined;
}

let host: ExtensionBridgeHost | null = null;

export function setExtensionBridgeHost(next: ExtensionBridgeHost | null): void {
  host = next;
}

/** The same presentation facts every App context receives, also when no App page can be opened. */
export function extensionPresentation(): ReturnType<ExtensionBridgeHost['presentation']> {
  return requireHost().presentation();
}

export function requireHost(): ExtensionBridgeHost {
  if (!host) throw new Error('App bridge host is not installed');
  return host;
}

/** What the host knows about one live extension surface. */
export interface SurfaceBinding {
  opening?: PreparedChatFile;
  extensionId: string;
  /**
   * Where this surface is (真源原则 13), the one shape every host keeps (`AppWhere`): the working copy it works on — a
   * session's (`session:<id>`, a session's tab) or a project's root folder (`project:<chat id>`, a page opened on a file of it)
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
  /** The version of `itemId` handed, read-only (a message's attachment, a `?v=` link): `ctx.file` names it. Absent: the file as it is now. */
  snapshot?: number;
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
  /** Who is working this page (`getContext().operator`): the person for every page the host draws; an agent for its `app_check` page. */
  operator: ExtensionOperator;
  metrics: ExtensionSurfaceMetrics;
  modal?: { id: string; data?: unknown };
  surface?: { id: string; data?: unknown; decorative?: boolean };
  /**
   * The theme this page is shown in, when it is not the host's: only a page an agent works (`app_check`'s), which takes
   * its pictures in light and dark (`showAgentPageInTheme`). Null for every surface a person sees — those follow the host.
   */
  themeMode: 'light' | 'dark' | null;
}

export interface ExtensionCallerOrigin {
  extensionId: string;
  kind: 'page' | 'background' | 'program';
  /** A page's binding; null for the background page and a program. */
  binding: SurfaceBinding | null;
  /** Its id with the file relay: a page's webContents id, a program's own (negative). */
  pageId: number;
}

export const bindings = new Map<number, SurfaceBinding>();

/** Native embedding uses only the host's live binding and host-measured surface bounds. */
export function extensionPagePresentation(caller: ExtensionCallerOrigin) {
  const binding = bindings.get(caller.pageId);
  const contents = webContents.fromId(caller.pageId);
  if (caller.kind !== 'page' || !binding || caller.binding !== binding || !contents || contents.isDestroyed()
    || binding.extensionId !== caller.extensionId || !workspaceSession(binding) || binding.embedderId === null
    || !Number.isFinite(binding.metrics.x) || !Number.isFinite(binding.metrics.y)) throw new Error('The App has no current native task surface');
  const embedder = webContents.fromId(binding.embedderId);
  if (!embedder || embedder.isDestroyed()) throw new Error('The App host window closed');
  return { embedder, metrics: binding.metrics, scale: contents.getZoomFactor() / embedder.getZoomFactor() };
}

/** Pages whose `gugu.reportError` someone reads back instead of a tab showing it (`app_check`). */
const errorWatchers = new Map<number, (message: string, level: 'error' | 'hint') => void>();

/**
 * What an App's real pages recorded (`gugu.reportError` — errors, and hints for its author like F62's; uncaught errors
 * come through the runtime's own report), wherever the page is: a group's side panel, a task's tab. Kept per App,
 * newest last, each with the page it came from and when (摩擦单 F68: `app_check` reads them — a hint a real page
 * recorded is not "the check passed"). The check's own page is not among them: what it reports goes to the check.
 */
interface ExtensionErrorRecord {
  at: string;
  message: string;
  /** `hint`: a note for the App's author (摩擦单 F62), not a sign the App is broken. */
  level: 'error' | 'hint';
  page: {
    /** `<extensionId>.<tabName>`; the background page and a program, said as such. */
    tabKind: string;
    chatId: string | null;
    itemId: string | null;
    sessionId: string | null;
    tabId: string;
    viewState?: Record<string, unknown>;
    navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean };
  };
}
const ERROR_RECORD_MAX = 50;
const errorRecords = new Map<string, ExtensionErrorRecord[]>();

/** The App's recent records from its real pages, newest last (摩擦单 F68, for `app_check`). */
export function recentExtensionErrors(extensionId: string): readonly ExtensionErrorRecord[] {
  return errorRecords.get(extensionId) ?? [];
}

/**
 * What a page says about itself (title / badge / error) goes to the window that draws it — a task's tab or a group's
 * slot alike; the renderer keeps it by page. A page drawn nowhere (`app_check`'s) has no header: the call succeeds.
 * It lasts as long as the document that said it: see `newDocument`.
 */
export async function sayAboutPage(binding: SurfaceBinding, action: ExtensionHostAction): Promise<void> {
  if (binding.embedderId !== null) await deliver(binding, action);
}

/** What a page, the background page or a program reports (`gugu.reportError`, or the host for it) — the one way it goes. */
export async function reportFrom(caller: ExtensionCallerOrigin, message: string, level: 'error' | 'hint'): Promise<void> {
  // A page someone is reading back (`app_check`) has no tab to show it on: it goes to them.
  const watcher = errorWatchers.get(caller.pageId);
  if (watcher) {
    watcher(message, level);
    return;
  }
  const { extensionId, binding, kind } = caller;
  const records = errorRecords.get(extensionId) ?? [];
  const page = binding
    ? { tabKind: `${extensionId}.${binding.tabName}`, chatId: binding.conversation, itemId: binding.itemId, sessionId: workspaceSession(binding), tabId: binding.tabId }
    : { tabKind: `${extensionId} (${kind === 'background' ? 'background page' : 'program'})`, chatId: null, itemId: null, sessionId: null, tabId: '' };
  records.push({ at: new Date().toISOString(), message, level, page });
  if (records.length > ERROR_RECORD_MAX) records.splice(0, records.length - ERROR_RECORD_MAX);
  errorRecords.set(extensionId, records);
  log.warn('Extension reported an error', { extensionId, chatId: binding?.conversation ?? null, message });
  if (level === 'error' && binding) await sayAboutPage(binding, { kind: 'reportError', message });
}

/**
 * An App page tried to go somewhere else (统筹 06:52, as L9 does on the phone): it stays where it is — `will-navigate`
 * keeps it on its own `gugu-ext://<id>` — and now its author hears why, as an error the page reported itself: the App's
 * record, its slot's red dot, `app_check`. A link out opens with `gugu.openBrowserTab`.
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
  void reportFrom({ extensionId: binding.extensionId, binding, kind: 'page', pageId: webContentsId }, message, 'error').catch(() => undefined);
}

/** `app_check`: hear what this page reports with `gugu.reportError`, until the returned stop. */
export function watchExtensionSurfaceErrors(webContentsId: number, onError: (message: string, level: 'error' | 'hint') => void): () => void {
  errorWatchers.set(webContentsId, onError);
  return () => {
    if (errorWatchers.get(webContentsId) === onError) errorWatchers.delete(webContentsId);
  };
}

/** Native guest shortcuts use the same host-stamped own-tab action as navigation.go. */
export async function forwardSurfaceNavigation(webContentsId: number, delta: -1 | 1): Promise<void> {
  const binding = bindings.get(webContentsId);
  if (!binding || binding.modal || binding.widget || binding.embedderId === null) return;
  await deliver(binding, { kind: 'navigateTab', delta });
}

export function deliver(binding: SurfaceBinding, action: ExtensionHostAction): Promise<ExtensionHostActionResult> {
  const host = requireHost();
  const { extensionId, tabId, pageId, conversation: chatId, embedderId } = binding;
  return host.deliver({ extensionId, sessionId: workspaceSession(binding), tabId, pageId, chatId, embedderId }, action);
}

/** What serving an extension needs. Read per request — see setupExtensionProtocol. */
export interface ExtensionBundle {
  apiVersion?: number;
  extensionId: string;
  /** Absolute path of the installed bundle directory. */
  rootDir: string;
  /** Currently granted hosts, mirrored into the served CSP. */
  networkHosts: readonly string[];
  declaredHosts: readonly string[];
}

type ConfiguredExtension = {
  session: Session;
  /**
   * Replaced whenever the extension is reinstalled, upgraded, or its grants
   * change. Everything below reads it live rather than capturing it, so a
   * session that outlives one version does not keep enforcing that version's
   * rules or serving its files.
   */
  bundle: ExtensionBundle;
};

export const configuredExtensionSessions = new Map<string, ConfiguredExtension>();

/** Partitions hardened in this run — the attach gate admits no others. */
export function configuredExtensionIds(): ReadonlySet<string> {
  return new Set(configuredExtensionSessions.keys());
}

/**
 * The extension a webContents belongs to, by session identity rather than by
 * URL: a webContents reports its session the moment it attaches, while its URL
 * may still be empty that early.
 */
export function extensionIdForSession(candidate: Session): string | null {
  for (const [extensionId, entry] of configuredExtensionSessions) {
    if (entry.session === candidate) return extensionId;
  }
  return null;
}
