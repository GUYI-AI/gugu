import type { AppWhere, PreparedChatFile } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionHostEvent, ExtensionOperator, ExtensionSurfaceMetrics } from '@shared/extensions/bridge-protocol';
import type { DesktopFilePage } from '@main/core/extensions/app-files';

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

/**
 * Who calls (真源原则 13: where a page is only fills its context): one of the App's pages, its background page, or its
 * MCP program. The last two sit in no session, no chat and no tab. Every verb takes its target as a parameter, so the
 * three are answered by one `dispatch`; a verb only one of them has says so in its row (`VerbFacts.only`).
 */
export interface BridgeCaller {
  extensionId: string;
  kind: 'page' | 'background' | 'program';
  /** A page's binding; null for the background page and a program. */
  binding: SurfaceBinding | null;
  /** Its id with the file relay: a page's webContents id, a program's own (negative). */
  pageId: number;
  /** As the files code sees this call: which file it may open without a capability (`ctx.file`; a program's, handed). */
  filePage(args: Record<string, unknown>, resource?: boolean): DesktopFilePage;
  /** File scope as a resource container; only a program derives its authority from the named parameters. */
  resourcePage(args: Record<string, unknown>): DesktopFilePage | Promise<DesktopFilePage>;
  /** Where its events go (`filesChanged`). */
  hear(event: ExtensionHostEvent): void;
  /**
   * A program's verb made inside an agent's call to it (the frame names the call): that agent, a bare uuid — null when
   * gugu does not know which — and it works on chats only as that agent (`asCallingAgent`). Absent: in no agent's call.
   */
  callingAgent?: string | null;
  /** The task stamped by main for this exact program call; never read from the tool arguments. */
  callingSession?: string;
  /** Lifetime of this exact host-stamped program call, including task interruption. */
  signal?: AbortSignal;
  /** Upstream cancellation only; unlike signal, normal tool completion does not abort it. */
  interruption?: AbortSignal;
  /** A page's: whether its preload read the person's activation as the call left the page (`CallRefusalCaller`). */
  gesture?: boolean;
}
