/**
 * ChatCommands and ScrollToItemOptions — host-injectable callback contracts.
 *
 * Extracted from index.tsx so that internal modules (chat-view, ChatRoot,
 * CommandsContext) can import these types without creating a circular
 * dependency through the package entry point.
 */

import type { SessionpageOpenedFileChunk, SessionpageOpenedFileReadRequest } from '@gugu/session-core/session-record/contract';
import type { SessionPatch } from '@gugu/session-core/acp';
import type { ViewportProtection } from './core/viewport-protection';
import type { ServedPage } from './core/markdown/figures';
import type { ChatAttachment, ChatMessage, OpenedOutput } from './model';

/** Recorded patch operations for one file on one completed turn's Edited card. */
export type RecordedFileChange = {
  turnId: string;
  path: string;
  patches: readonly SessionPatch[];
};

export type ChatViewCommandId = 'chat.scrollToTop' | 'chat.scrollToBottom';

export type ChatViewCommand = {
  id: ChatViewCommandId;
  label: string;
  defaultKeybinding?: string;
};

export const CHAT_VIEW_COMMANDS = [
  {
    id: 'chat.scrollToTop',
    label: 'Scroll to top',
    defaultKeybinding: 'Mod+ArrowUp',
  },
  {
    id: 'chat.scrollToBottom',
    label: 'Scroll to bottom',
    defaultKeybinding: 'Mod+ArrowDown',
  },
] as const satisfies readonly ChatViewCommand[];

/**
 * Typed callbacks that host apps inject to respond to user actions inside the
 * chat transcript. Pass via `createChatView({ commands })` or update later
 * via `view.setCommands(commands)`.
 */
export type ChatCommands = {
  /**
   * A row has come on screen from behind a fold (an opened process, an opened exchange), or is drawn from an item its
   * page held back (`held`). A host whose pages carry turns in their folded form reads that row's turn again, whole, and
   * puts it in place; the row shows what it has until then. `itemId` is the row's; it starts with its turn's id.
   */
  onHeldShown?: (itemId: string) => void;
  /** Mounted rows and reading intent for residency; never an unread acknowledgement. */
  onViewportProtection?: (protection: ViewportProtection) => void;
  /** Open the host's credit page after an authoritative credit exhaustion failure. */
  onRechargeCredits?: () => void;
  /** Retry the same durable input identity, in place. */
  onRetrySend?: (itemId: string) => void;
  /**
   * The chat files a painted block's pills link (`gugu-file://…`): the host follows each and hands its name, or why it
   * cannot be read, to `ChatState.session.setFileReading` whenever that changes; the pills are built with it. The
   * returned cleanup runs when the block is no longer painted.
   */
  onFileLinksShown?: (hrefs: readonly string[]) => void | (() => void);
  /** The containing surface's existing popup layer, outside the transcript pane. */
  popupContainer?: () => HTMLElement | undefined;
  /** Mount the host's tooltip without coupling Solid to the host UI framework. */
  onTooltipMount?: (target: { root: HTMLElement; text: string }) => void | (() => void);
  /**
   * A quoted message's words as the host writes every quoted line (a file, a picture, a voice message by its kind; a
   * message that is gone says so), so the line a reply's bubble opens with reads as a chat's (@@@conversation-quote-line).
   * `messageId` is the quoted message's own; `unloaded` marks words not read yet, which are not a sign it is gone.
   */
  quoteLineText?: (content: string, quoted: { messageId?: string; gone?: boolean; unloaded?: boolean }) => string;
  /**
   * Paint the host's one-line quote into the slot at the top of a reply's bubble; `mine` is a person's bubble (the right side).
   * `messageId`: a quoted message this transcript does not hold; the host reads it and hands it to `ChatState.session.setQuotedMessage`.
   */
  onQuoteLineMount?: (target: { root: HTMLElement; sender: string | null; text: string; mine: boolean; label: string; messageId?: string; onOpen?: () => void }) => void | (() => void);
  /** Mount the host's existing failed-message menu in the measured status line. */
  onInputSendFailureMount?: (target: { root: HTMLElement; itemId: string; error?: string; reason?: string; retryable: boolean; discardable?: boolean }) => void | (() => void);
  canDiscardSend?: (itemId: string) => boolean;
  onDiscardSend?: (itemId: string) => void;
  /** A recycled row supplies live getters; the host returns its DOM-listener cleanup. */
  onMessageTextMount?: (target: { root: HTMLElement; menuRoot?: HTMLElement; files?: HTMLElement; itemId: string; message: () => ChatMessage; sender?: () => string | null; commands?: () => ChatCommands }) => void | (() => void);
  /**
   * A slot for one message the agent sent to people (`ChatMessage.sentMessages`): the host draws it with the chat's
   * MessageBody inside `root` and reports the drawn size with `ChatState.session.setBodySize(message.id, …)`.
   */
  onMessageBodyMount?: (target: { root: HTMLElement; message: import('@gugu/core/shared/types/chat').MessageItem }) => void | (() => void);
  onOpenSender?: (target: import('./lib/sender-target').MessageSenderTarget) => void;
  conversationAgentSession?: () => string | null;
  /** One piece of a file this session handed to people, read on its machine by the session's own check (an owner notification's file). */
  readConversationFile?: (request: SessionpageOpenedFileReadRequest) => Promise<SessionpageOpenedFileChunk>;
  /** External agents may expose only their public identity, with no readable session. */
  conversationAgentUserId?: () => string | null;
  /** Recorded-conversation hosts can supply an event clock without freezing the UI scheduler. */
  conversationClock?: () => number;
  /** The session page this transcript is drawn on, when what is clicked here opens beside it; null: a page with no room beside it (a phone's). */
  conversationPage?: () => { kind: 'session'; projectId: string; sessionId: string } | null;
  /** Display name of the agent owning this transcript, supplied by its host. */
  conversationAgentName?: () => string | null;
  /** Authorized IM system notices stay visible in their process header, even when folded. */
  conversationProcessNotice?: (processId: string) => { id: string; text: string } | null;
  onConversationReply?: (itemId: string) => void;
  /** Exact source row receiving the shared chat source-message flash. */
  flashMessageId?: string | null;
  onCopyError?: (error: unknown) => void;
  /** The host owns clipboard access; shared transcript components never fall back to a WebView API. */
  writeClipboardText?: (text: string) => Promise<void>;
  /** What a copy of the agent's words puts on the clipboard; absent = the words as they are. */
  agentCopyText?: (text: string) => string;
  /** The second line of a file a turn made, as the host words it; absent = the type as it is. */
  agentFileDetail?: (detail: string) => string;
  canRevertMessage?: (itemId: string) => boolean;
  onEditMessage?: (arg: { itemId: string }) => void;
  /** Host-owned draft: virtual row reuse must not move it to another message. */
  editingMessage?: {
    itemId: string;
    text: string;
    pending: boolean;
    canSubmit: boolean;
    /** What sending will do to the rest of the task, when it does anything. */
    notice?: string;
    onChange: (text: string) => void;
    onCancel: () => void;
    onSubmit: () => void;
    /** Present only when the agent can also restore the files changed from this message on. */
    restoreFiles?: { checked: boolean; onChange: (checked: boolean) => void };
  };
  /**
   * Called when the user clicks a file path in a diff header, file-op row,
   * resource-link card, or inline prose link.
   */
  onOpenFile?: (arg: {
    path: string;
    itemId: string;
    source: 'diff' | 'file-op' | 'resource-link' | 'prose-link';
    /** The place in it a prose link names (`path#k=v&…`, `#L10`), as a group file's pill carries it (`classifyLink`). */
    at?: Record<string, string>;
  }) => void;
  onOpenFileChange?: (change: RecordedFileChange) => void;

  /**
   * Called when the user clicks an attachment inside a user message bubble ——
   * 图片缩略图与文件 chip **同一个回调**,由宿主按 `attachment.kind` 决定怎么打开
   * (图 → 看图,文件 → 用它该用的方式打开)。❌ 别为文件另开一个口子:两种附件在产品里
   * 是同一件事,分成两个回调会让宿主两边各实现一次(#5269)。
   */
  onViewAttachment?: (arg: {
    attachment: ChatAttachment;
    itemId: string;
    source: 'user-message' | 'tool-output';
    /** 被点的那张缩略图(文件 chip 没有)。 */
    thumb?: HTMLElement;
    /** Reuse the viewer’s successful retry to restore the thumbnail without a separate read. */
    onPreview?: (url: string) => void;
  }) => void;

  /** Fetch a tool result image from its own conversation record without loading the other media. */
  readToolImage?: (itemId: string, index: number) => Promise<{ mimeType: string; data: string } | null>;

  /**
   * Resolve an attachment id to a displayable data URL. Used for committed
   * messages whose transcript stores attachment metadata but not bytes.
   */
  resolveAttachment?: (attachment: { id: string; name: string }) => Promise<string | null>;

  /** A picture this device holds itself (one it sent), drawn in the first frame with no read; null: resolve it. */
  heldAttachment?: (attachment: { id: string; name: string }) => string | null;

  /**
   * Where a published video (its file link) is read in ranges, for its first frame as the cover of its output tile.
   * The tile releases it when it is no longer drawn. Null: no such address (the tile shows no cover).
   */
  resolveVideo?: (href: string) => Promise<{ url: string; release: () => void } | null>;

  /**
   * Called when the user clicks the stop button on the current user message
   * while the agent is generating.
   *
   * ⚠️ 这个回调**同时是那个按钮的开关**：`UserMessageCard` 只在宿主注入了它的时候才渲染
   * 停止按钮。以前不是这样 —— 按钮只看 `turnStatus === 'generating'`，而唯一的产品宿主
   * （`acp-chat-panel.tsx` 的 `transcriptCommands`）从来没有注入过 `onStop`，
   * 于是 `commands().onStop?.(...)` 整条短路：**按下去什么都不会发生**，
   * 与 #3500 是同一个形状（`?.` 被当成了语法级 fallback）。
   * ⇒ 现在「没接回调」在结构上等于「不渲染控件」，符合本仓「要么真生效，要么不渲染」。
   */
  onStop?: (arg: { itemId: string }) => void;

  /**
   * Called when the user clicks the "取回指令 / Restore prompt" action on a settled
   * turn-outcome row (`error` / `cancelled`). `text` is that turn's original user
   * prompt; the host is expected to put it back into the composer **unsent**.
   *
   * # ⚠️ 这**不是** retry，也**不是** continue —— 名字必须说实话
   *
   * 上游 `elements-error-state` 的 retry 只在 agent 能退回时存在（`_session/revert` 或插件的 `acp.revert` 钩子，那时失败行给的是
   * `onEditMessage` 的「退回重新编辑」，见 `turn-outcome.def.tsx` 顶部）；不能退回时没有 rewind / truncate。所以这个回调的语义被刻意收窄成一件**能被证实**的事：
   * **把那条指令还给输入框**。要不要真的再跑一次，由用户看过之后自己按发送 ——
   * 副作用的风险归判断得了它的那个人。
   *
   * ⇒ 宿主实现里 ❌ 不许把它接成 `sendPrompt`。接成发送就是把「取回」偷换成「重发」，
   * 那正是这张票拒绝交付的那个会骗人的按钮。
   *
   * 与 `onStop` 一样，这个回调是控件的开关：宿主不注入 ⇒ 那一行不渲染任何按钮。
   */
  onRestorePrompt?: (arg: { itemId: string; text: string; source: 'turn-outcome' }) => void;

  /** A failed compaction's 「重试」: the host sends `/compact` again, as the person would type it. */
  onRetryCompaction?: () => void;

  /** A failed turn's 「报告问题」: the host opens its feedback form about this turn. Not given ⇒ no button. */
  onReportTurn?: (arg: { turnId: string; startedAt?: number; endedAt?: number; summary: string }) => void;

  /** Explicit native-phone retry starts one new attempt and preserves the old
   * ledger. This is not provider rewind or retry of an unaccepted message. */
  onRetryPhoneSession?: (arg: { itemId: string; jobId: string }) => Promise<boolean>;
  canRetryPhoneSession?: (jobId: string) => boolean;


  /**
   * 计划审批卡（#7139）上点了一个选项：宿主用会话自己的 `requestId` / `optionId` 答那条待批请求
   * —— 与输入框上那条审批答的是同一个请求、同一个动作。宿主不注入 ⇒ 卡上的选项置灰（卡照画，答不了）。
   */
  onResolvePermission?: (arg: { requestId: string; optionId: string; source: 'plan-review' }) => void;

  /**
   * #7103 这一轮是咕咕拒的(`outcome.guguReason`,取票没签出来):宿主按它自己的原因表说那一句、给那一个按钮
   * (与起任务那一页同一张表),❌ 在这个包里另抄一份。给了按钮就不再摆「取回指令」—— 一句话一个按钮。
   * 宿主不注入 ⇒ 那一行照常说「回合未能完成」。
   */
  describeRefusal?: (guguReason: string) => { text: string; action?: { label: string; run: () => void } };

  /**
   * #1878 「这个模型不支持 Auto」那一行上的按钮:打开输入框的权限档菜单(与模型菜单的 `openRequest` 同一种开法)。
   * 宿主不注入 ⇒ 那一行只说话、不摆按钮。
   */
  onChangePermission?: () => void;

  /**
   * Synchronously classify an `href` from a rendered markdown link.
   * Returns `{ kind: 'workspace-file'; path: string; at? }` for workspace files (`at` the place its `#…` names),
   * `{ kind: 'group-file'; itemId, at? }` for a file of a group (`gugu-file://…`, claimed first by `onOpenLink`; `at` the place a pill points at),
   * or `{ kind: 'external' }` to keep the default external-link behavior.
   */
  classifyLink?: (
    href: string,
  ) => { kind: 'workspace-file'; path: string; at?: Record<string, string> } | { kind: 'group-file'; itemId: string; at?: Record<string, string> } | { kind: 'conversation'; href: string } | { kind: 'external' };

  /** A product link or file pill, handed to the host's common link opener before local paths. */
  onOpenLink?: (href: string) => boolean;

  /** A web link's click, after product links and workspace files have had their own openers. */
  onOpenWebLink?: (href: string, click: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>) => boolean;

  /** A markdown link clicked whose address the sanitizer removed (a scheme Gugu does not open): the host says it cannot open it. */
  onUnopenableLink?: () => void;

  /**
   * 点了一张附件卡(#7193):agent 用 `session_open_in_tab` 打开过的那份文件 / 网页。宿主重新打开它 ——
   * 桌面与对话顶部「输出」里点那一条同一个动作。不接 = 卡片只看不点。
   */
  onOpenOutput?: (arg: { output: OpenedOutput; itemId: string }) => void;

  /**
   * An opened image's bytes for its card's thumbnail, read where the file is. null or a failed read: no thumbnail, the
   * card keeps its icon. Not given: every card keeps its icon.
   */
  readOutputImage?: (output: OpenedOutput) => Promise<Blob | null>;

  /**
   * 这一份在这一端打不开时,卡上说为什么(手机上那台电脑的 localhost 网页:手机够不着)。
   * 返回 null = 打得开。不接 = 都打得开。打不开的卡只看不点,❌ 摆一枚点了没反应的「打开」。
   */
  outputUnavailable?: (output: OpenedOutput) => string | null;

  /**
   * 附件卡右边「打开方式」那枚(「Open in ▾」):`label` 写在钮上(桌面「打开方式」、手机「预览」= 点整行时的打开方式);
   * `menu` 时点它宿主在 `anchor` 旁边弹出全部打开方式(owner 10-15:「应该是以什么方式打开,默认是打开在侧边栏」)。
   * 菜单只会有一项时 `menu: false`、`label` 就是那一项的字:钮就是那一项,点它宿主直接做,❌ 弹只有一项的菜单。
   * 返回 null / 不接 = 没有这枚钮。
   */
  outputOpenMode?: (output: OpenedOutput) => { label: string; menu: boolean } | null;
  onOutputMenu?: (arg: { output: OpenedOutput; itemId: string; anchor: HTMLElement }) => void;

  /**
   * Called when the user clicks a Mermaid diagram block preview. `thumb`: the block's drawn `<svg>`, when drawn.
   */
  onViewMermaid?: (arg: { chart: string; blockId: string; source: 'mermaid-block'; thumb?: HTMLElement | null }) => void;
  /** Opens a themed SVG figure in the host image viewer. */
  onViewSvg?: (svg: string, thumb: HTMLImageElement) => void;
  /** Serves an html-render page at an address of its own (figures.ts `servePage`); without it a page is srcdoc. */
  servePage?: () => ServedPage;

  /**
   * Called when the user clicks a resolved @-mention chip in the transcript.
   * `id` is the stable identifier (e.g. a file path); `label` is the raw @-token text.
   */
  onClickMention?: (arg: {
    id: string;
    label: string;
    kind: 'file' | 'issue' | 'symbol' | 'custom';
    itemId: string;
    source: 'prose-mention';
  }) => void;

  /**
   * 列表末尾那一行后台任务里按了「停止」:真把它停掉。`stopId` 是报给供应商的那个 id —— 后台命令是它的
   * asyncTaskId,子智能体是派它那次调用的 tool_use id(#5117)。宿主不接 ⇒ 那一行没有停止键。
   */
  onStopBackgroundTask?: (arg: { stopId: string }) => void;
  /**
   * 按了 ×:只把这一条从列表末尾那一行收起来,❌ 不停它(它照旧在跑)。`entryId` 是转录条目 id。
   * 宿主不接 ⇒ 没有 ×。
   */
  onDismissBackgroundTask?: (arg: { entryId: string }) => void;
  /** 列表末尾「当前状态」那一行上按了第 `index` 颗键(`SessionCondition.actions` 的序号);做什么由宿主定。 */
  onConditionAction?: (arg: { index: number; anchor: HTMLElement }) => void;
};

export type ScrollToItemOptions = {
  /** Where to align the row within the viewport. Default: 'start'. */
  align?: 'start' | 'center' | 'end';
  /** Additional pixel offset applied after alignment. Default: 0. */
  offset?: number;
  /** Native scroll behavior. Default: 'auto'. */
  behavior?: ScrollBehavior;
};
