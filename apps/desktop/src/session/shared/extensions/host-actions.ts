import type { TabOpenIntent } from '@shared/view-state';
import type { GuguLinkTarget, LinkPlace } from '@gugu/core/shared/ui/guguLink';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import type { AppComposeDetail, AppForwardFilesDetail, AppOpenWithDetail, AppShowMessageDetail, MountedFilePeek, PeekTarget, ViewBox } from './app-runtime-protocol';
import type { AppScript, ChooseDeviceArgs } from './bridge-protocol';
import type { ExtensionManifest } from './manifest';
import type { MarketCodeSource } from './market';
import type { AppOrigin, ApprovedApp } from './upgrade';
import type { AppModalPage } from './app-modal';

/**
 * What the bridge asks the renderer to do on an extension's behalf.
 *
 * The split is deliberate: **main decides whether it is allowed** (identity can
 * only be read from the session, and grants only main holds), **the renderer
 * decides how it looks** (it owns the tab strip and the conversation). Neither
 * half can do the other's job, so neither half can be bypassed.
 *
 * Every action carries the extension it came from. The renderer needs that to
 * attribute what it draws —「扩展只负责喊一声…消息由 gugu 组装并投进对话」means
 * the delivered message must be identifiable as the extension's, not the user's.
 * Refs #2374.
 */

/**
 * 摩擦单 F52 An install that happened, whose window has not taken it in yet: said first in the answer's `next`, never
 * an error. One sentence for main (which installs) and the MCP host (which rewrites `next` for a group App); an
 * answer carrying it is marked `window: 'not-confirmed'`.
 */
export const INSTALLED_NOT_SHOWN_NOTE =
  'It is installed; the gugu window has not confirmed it yet (it may be busy), so the App shows there in a moment or after a reload.';

export interface AppHostActionOrigin {
  extensionId: string;
  /** null: a slot in no session (a group's side panel) — only what a page says about itself comes from one. */
  sessionId: string | null;
  tabId: string;
  /** The asking page (its webContents id): what the host draws for it goes in the window that page is drawn in. */
  pageId: number | null;
  /** The conversation the page is drawn in (a topic itself, not its folder's chat); null when none. What it opens shows there. */
  chatId: string | null;
}

/** Where a link was clicked: the message it is in, or the agent session page it is on. */
export type LinkClickSource = { message?: MessageItem; from?: SessionClickPlace };
/**
 * A click on an agent's session page: what it opens shows beside that page, ❌ in place of it (owner 2026-12-05). The
 * page itself is the place — whether a private chat with the agent exists has no say in it.
 */
export type SessionClickPlace = { kind: 'session'; projectId: string; sessionId: string };

/** The commands a page gives its keys up for: to the next region, the one before, the message box. */
export const PAGE_EXIT_COMMANDS = ['app.focusNextPane', 'app.focusPreviousPane', 'session.focusComposer'] as const;
export type PageExitCommand = (typeof PAGE_EXIT_COMMANDS)[number];

export type AppHostAction =
  | { kind: 'taskMessage'; text: string }
  | { kind: 'navigateTab'; delta: -1 | 1 }
  /** One of the keys that lead out of the page was pressed in it (webview-policy). */
  | { kind: 'leavePage'; command: PageExitCommand }
  | { kind: 'openAppModal'; page: AppModalPage }
  | { kind: 'closeAppModal'; id: string }
  | { kind: 'focusAppModalClose'; id: string }
  | { kind: 'setTabTitle'; title: string }
  | { kind: 'setTabBadge'; badge: number | string | null }
  | { kind: 'setTabDirty'; tabId: string; dirty: boolean; webContentsId: number }
  | { kind: 'openBrowserTab'; url: string }
  | { kind: 'openFolderTerminal'; chatId: string; deviceId: string | null; path: string; name: string }
  | { kind: 'reportError'; message: string }
  /** The page loaded another document (a reload, another of the App's pages): what the old one said about itself goes. */
  | { kind: 'newDocument' }
  /** `gugu.dispatch` with `draft`: into the composer of the chat (the window brings it up), or of that agent's session. */
  | { kind: 'compose'; detail: AppComposeDetail }
  | { kind: 'compose'; sessionId: string; text: string }
  /** `gugu.showMessage` / `files.openWith`: the window that shows chats does it, bringing the chat up. */
  | { kind: 'showMessage'; detail: AppShowMessageDetail }
  | { kind: 'openWith'; detail: AppOpenWithDetail }
  /** A session's working-copy file (`files.openWith`): opened in that session's pane as a click there opens it. */
  | { kind: 'openSessionFolder'; folder: string }
  /**
   * `among`, `origin` (API 57, `openingViewOf`): the working copy's images shown with it, and the clicked picture's box in the page.
   * `person`: the person pressed it in the Folder App's list above the working copy (`@@@above-the-copy`): opened as their click.
   */
  | { kind: 'openSessionFile'; sessionId: string; projectId: string | null; deviceId: string | null; path: string; ask: boolean; person?: true; intent?: TabOpenIntent; viewState?: Record<string, unknown>; among?: string[]; origin?: ViewBox }
  /** `files.forward`: the window's forward page for chat files (ChatFileForwardHost). */
  | { kind: 'forwardFiles'; detail: AppForwardFilesDetail }
  /** G1 Beside the page that asked, in its own slot (the origin's): the page stays as it is. */
  | { kind: 'peek'; target: PeekTarget | MountedFilePeek }
  /** A link's or a banner's click (no page asked): the App in a chat's panel, or — naming no chat — on its own page. */
  | { kind: 'openApp'; extensionId: string; tab?: string; chatId?: string }
  /** `sender`: that person's or agent's private chat, as a click on their name opens it (`showSession`'s `orChatWith`). */
  | { kind: 'openLinkTarget'; target: GuguLinkTarget | { kind: 'sender'; userId: string }; source?: LinkClickSource }
  /** An install could not give the chat it was asked for (main's own, no page asks it): the window says so, with the App's page. */
  | { kind: 'notGivenAt'; extensionId: string; chat: { id: string; name: string } }
  /** A banner's click naming a chat's file: opened in its chat, as a link to it is. */
  | { kind: 'openChatFile'; chatId: string; itemId: string; onlyIfOpen: string; intent?: TabOpenIntent }
  /**
   * A chat file opened as a link to it is (`chatId`: only where the asker named it); `fileName` titles its waiting tab.
   * `among`, `origin` (API 57, `openingViewOf`): the chat's files shown with it, and the clicked picture's box in the page
   * (the phone host, which draws the page's frame itself, gives it already on the window).
   */
  | { kind: 'openChatFile'; chatId?: string; itemId: string; intent?: TabOpenIntent; viewState?: Record<string, unknown>; fileName?: string; at?: Record<string, string>; among?: string[]; origin?: ViewBox }
  /** #1925 (44) `gugu.toast(text)`: the host's own toast, the text alone (main checked the page, its focus and the rate). */
  | { kind: 'toast'; text: string };

export interface AppHostActionCommand {
  /** The page that asked; null for a link's or a banner's click, which no page made. */
  origin: AppHostActionOrigin | null;
  action: AppHostAction;
}

/** The renderer-command method name these arrive under. */
export const APP_HOST_ACTION_METHOD = 'extensions.hostAction';

/**
 * 装完一个扩展之后,宿主用它告诉渲染端「已装的集合变了,重新登记 tab」。
 *
 * 需要它是因为登记只发生在会话页**挂载**时、从设置里装时、以及 open_in_tab 撞到未知 tab 时 ——
 * agent 自己装完之后一处都不经过,于是新 tab 要整页刷新才出现(owner 实测 #4135)。
 */
export const APP_INSTALLED_CHANGED_METHOD = 'extensions.installedChanged';

/** Main asks the window for members' faces (`lib/memberFaces.ts`): `{ people: { id, avatar }[] }` → the faces by id. */
export const APP_MEMBER_FACES_METHOD = 'extensions.memberFaces';
/** A file page asks its embedder for the active account's menu and tells it which program opened successfully. */
export const APP_OPEN_IN_MENU_METHOD = 'extensions.openInMenu';
export const APP_REMEMBER_OPEN_IN_METHOD = 'extensions.rememberOpenIn';

/** #7158 Main asks the window which project its task list has a session under: `{ sessionId }` → the project id, or null. */
export const APP_LISTED_SESSION_METHOD = 'extensions.listedSession';

export const APP_FOLDER_TERMINAL_OFFER_METHOD = 'extensions.folderTerminalOffer';
/** null: not offered (the terminal switch is off). */
export type FolderTerminalOffer = { ok: true } | { ok: false; reason: string } | null;

/**
 * `gugu.dispatch` naming no target: main asks the window that draws the page to let the person pick one (`DispatchSheet`):
 * `DispatchAsk` → `DispatchPicked`, or null when they cancel. It waits on a person, so it closes by itself after
 * `INSTALL_CONSENT_HUMAN_WINDOW_MS`, as an install's consent does (ipc-bridge's clock is longer).
 */
export const APP_PICK_DISPATCH_TARGET_METHOD = 'extensions.pickDispatchTarget';

/** API 81 `<gugu-device-picker>`: the host's list of computers, opened at the element in the window that draws the page. */
export const APP_CHOOSE_DEVICE_METHOD = 'extensions.chooseDevice';
/** The window already checked the App and its grant. Only its current account can answer these local reads and edits. */
export const APP_ACCOUNT_WORKSPACE_METHOD = 'extensions.accountWorkspace';
export type AppWorkspaceRequest =
  | { kind: 'page'; accountId: string; id: string }
  | { kind: 'roster'; accountId: string }
  | { kind: 'folder'; accountId: string; deviceId: string; path: string }
  | { kind: 'session'; accountId: string; sessionId: string; includeAgent: boolean }
  | { kind: 'draft'; accountId: string; workspace: string; id: string; text?: string | null };

export interface AppChooseDeviceAsk extends ChooseDeviceArgs { extensionId: string; webContentsId: number }
/** API 82 `gugu.approveScripts`: the shell's consent sheet in the window that draws the page, each script's text under its details; true: yes. */
export const APP_APPROVE_SCRIPTS_METHOD = 'extensions.approveScripts';
export interface AppApproveScriptsAsk { extensionId: string; scripts: AppScript[] }
/** API 65 `gugu.credentials.choose`: the host's dialog to pick or save the App's credential for a website, in this window. */
export const APP_CHOOSE_CREDENTIAL_METHOD = 'extensions.chooseCredential';

/**
 * 留给**人**读完权限再决定的时间,谁发起的安装都是这一个。
 *
 * 产品决定:owner 定约 5 分钟(原先 30 秒,「30 秒太短了」)。取 280 秒是要比 harness 自己的工具调用上限
 * (300 秒)短:agent 发起的安装总在它放弃之前有确定结果。它同时是渲染端那口钟,主进程的 IPC 截止线按它推算
 * 并严格更长,见 ipc-bridge 的 HUMAN_DECISION_TIMEOUT_MS。
 */
export const INSTALL_CONSENT_HUMAN_WINDOW_MS = 280_000;

/** #7290 The largest App package `app_install { device, source_dir }` sends to another machine: the sender checks it, the receiver caps the upload at it. */
export const FOLDER_PACKAGE_MAX_BYTES = 25 * 1024 * 1024;

export type AppInstallConsentOutcome =
  | 'confirmed'
  | 'declined'
  | 'dismissed'
  | 'timeout';

/**
 * D-30 (主人 10-06「肯定是能选的啊」, on 主人 10-02's 「在哪些地方启用」): one place an App's agent tools can reach, as the
 * person picks it — never anything an App's own verbs read (125 10-05):
 * - `here`: this computer's agents, every one (`here:all`; an App nobody chose for reaches them, 125 10-06), kept with the
 *   install;
 * - `agent`: one of the person's agents — what the database keeps is the private chat with it (`id`);
 * - `group`: one of the person's groups.
 */
export interface EnablePlace {
  id: string;
  kind: 'here' | 'agent' | 'group';
  name?: string;
  /** An agent's: who it is (its face's seed when it has no picture of its own). */
  agentId?: string;
  enabled: boolean;
  /** Drawn as the chat list draws it: an agent's face, a group's picture or the default group face. */
  avatar?: string | null;
  memberCount?: number;
  /** When it last spoke: the ones recently talked in first. */
  lastAt?: string | null;
  /** The names of a group's topics: a topic's name finds its group. */
  topics?: string[];
  /** An install from a card: the chat the card is in (marked 「卡片所在」, 方案 A). */
  card?: boolean;
}
export const HERE_ALL = 'here:all';

/**
 * Who an App is given to, as the host answers it: this computer's half (`hereGiven`, kept with the install) and the chats the
 * account's rows give it at (`enabled`). The places themselves are drawn from the person's chat list (`placesOfChats`).
 */
export interface AppGiven {
  hereGiven: string[];
  enabled: string[];
}

/** An App installed here that did not come from a chat: where it came from (none when never kept) and its version. */
export interface InstalledOver {
  from: AppOrigin | undefined;
  version: string;
}

/**
 * A chat package's consent: who sent it. `replaces` (摩擦单 F66): the one installed came from someone else's chat
 * package — their name (null when not known). `over`: the one installed came from elsewhere (the market, a folder).
 * Either way it is another publisher's App under the same id, asked about in full.
 */
export interface AttachmentSheetSource {
  from: string;
  replaces?: string | null;
  over?: InstalledOver;
}

export interface AppInstallConsentRequest {
  /** Removing one installed fork; the same human confirmation transport, never uninstall. */
  removeVariant?: { name: string; active: boolean };
  sourceDir: string;
  manifest: ExtensionManifest;
  manifestDigest: string;
  installed?: ApprovedApp & Pick<ExtensionManifest, 'version'>;
  revokedPermissions: string[];
  /** A package from a chat: who sent it, and what installed here it replaces (`AttachmentSheetSource`). */
  attachment?: AttachmentSheetSource;
  /** From the market (installExtensionFromMarket): where this version's code is, as the market recorded it, and what it changed. */
  market?: { source: MarketCodeSource; releaseNotes?: string; releaseNotesLocalized?: Record<string, string> };
  /** Who gets its tools on the computer it installs on (architecture §4: an install writes this computer's half only). */
  given?: InstallGrant;
  /** D-31 The one ask, wherever it is drawn: its approval in the agent's session and this window's sheet share it. */
  requestId?: string;
  /** D-31 An agent asked for it: the sheet says 「〈agent〉要装 X」, with its face. */
  requester?: AppConsentRequester;
  /** D-31 The computer it installs on, when that is not the one asking (`app_install { device }`): its agents are that one's. */
  machine?: string;
}

/**
 * What an install gives on the computer it lands on — the only thing an install changes about who may use an App there:
 * a first install there gives every agent on it (`here:all`); an agent installing for a chat adds that one chat; an App
 * installed there already keeps what it gives. Naming agents, groups and projects is the App page's (`changeAppPlaces`).
 */
export type InstallGrant = { first: true } | { first: false; chat: { id: string; name: string } };

/** The agent an install was asked for by: its name, and its id for its face (each surface draws it as its chat list does). */
export interface AppConsentRequester {
  name: string;
  agentUserId: string | null;
}

/**
 * D-31 An App install asked as an approval in the agent's session (`AskOrigin` kind `app-install`): what a phone, another desktop
 * or this one needs to draw its own sheet for it, and to answer it back through the session (the option, with the digest).
 */
export interface AppInstallAsk {
  request: AppInstallConsentRequest;
  approvalChatId?: string;
}

/** Host-only delivery. Only the locator and display names leave the session. */
export interface AppApprovalDestination {
  chatId: string;
  agentUserId: string;
  post: (itemId: string, app: string, agent: string) => void;
}
export const APP_INSTALL_OPTION = 'install';
export const APP_INSTALL_DECLINE_OPTION = 'decline';

/** The App install a session's approval asks about, when it is one (read on every surface from `Settlement.origin`). */
export function appInstallAskOf(origin: { source: string; payload?: unknown } | undefined): AppInstallAsk | null {
  if (origin?.source !== 'app-install') return null;
  const payload = origin.payload as Partial<AppInstallAsk> | null;
  return payload && typeof payload.request === 'object' && payload.request ? (payload as AppInstallAsk) : null;
}

export interface AppInstallConsentResult {
  outcome: AppInstallConsentOutcome;
  /** owner 10-16: the person's other computers it also goes on, ticked in the same sheet (only when the sheet listed them). */
  alsoOn?: string[];
}

/** owner 10-16 One of the person's other computers an install may also go on, as the sheet names it. */
export interface InstallAlsoOnMachine {
  id: string;
  label: string;
  /** Listed but not to be ticked, and why (owner 09-25「完整能力披露」): a folder's App goes on this computer only. */
  disabledReason?: string;
}

/**
 * The person's other computers, each by name: what the install sheet offers to install on too (owner 10-16). Offline ones are
 * listed as well — the sheet greys them, as everywhere a machine is picked.
 */
export const alsoOnMachines = (devices: readonly { id: string; label: string; cloudComputerHost?: true }[], here: string | undefined, disabledReason?: string): InstallAlsoOnMachine[] =>
  devices.filter((device) => device.id !== here && !device.cloudComputerHost).map((device) => ({ id: device.id, label: device.label, ...(disabledReason ? { disabledReason } : {}) }));

export const APP_INSTALL_CONSENT_METHOD = 'extensions.requestInstallConsent';
/** D-31 The ask was answered elsewhere (or ran out): this window's sheet for it goes. */
export const APP_INSTALL_CONSENT_CLOSE_METHOD = 'extensions.closeInstallConsent';

/**
 * The consent is asked where the person is (摩擦单 F6): the group chat, its side panel, the session page —
 * never by switching the view. The session page's own dialogs live inside its (possibly hidden) mount,
 * so the ask goes to the window's shell as a window event; the shell's consent sheet, drawn over
 * whatever is on screen, marks it `shown` at once and answers with EXTENSION_CONSENT_ANSWER_EVENT.
 */
export const APP_CONSENT_EVENT = 'gugu:extension-consent';
export const APP_CONSENT_ANSWER_EVENT = 'gugu:extension-consent-answer';
/** What an install runs, word for word, folded under the plain sentence (「详情」): the programs' command lines. */
export interface AppConsentDetails {
  label: string;
  caption: string;
  lines: string[];
}

export type AppConsentEventDetail =
  | {
      type: 'ask';
      requestId: string;
      title: string;
      description: string;
      details?: AppConsentDetails;
      /** Who gets its tools where it lands (`InstallGrant`). Absent: it gives agents no tools. */
      given?: InstallGrant;
      /** D-31: the agent that asked, drawn above the title with its face. */
      requester?: AppConsentRequester;
      /** D-31: the computer it installs on, when that is not the one showing the sheet — its agents are that computer's. */
      machine?: string;
      /** owner 10-16: the person's other computers it may also go on with this one yes, each by name. Absent: not asked. */
      alsoOn?: InstallAlsoOnMachine[];
      confirmLabel: string;
      /** What the button that says no says, when 「取消」 would mislead (first run: 「不装」 is never asked again). */
      cancelLabel?: string;
      /** Set to true by the shell's sheet when it takes the ask. */
      shown: boolean;
    }
  /** The ask ran out (INSTALL_CONSENT_HUMAN_WINDOW_MS), or was answered on another surface (D-31): the sheet goes. */
  | { type: 'close'; requestId: string };
export interface AppConsentAnswerDetail {
  requestId: string;
  outcome: Exclude<AppInstallConsentOutcome, 'timeout'>;
  /** owner 10-16: the other computers ticked, when the sheet listed them. */
  alsoOn?: string[];
}

export type AppHostActionResult = LinkPlace | 'own' | { navigated: boolean } | void;
