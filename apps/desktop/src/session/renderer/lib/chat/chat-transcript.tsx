/**
 * chat-transcript.tsx — React adapter for @gugu/session-chat-ui.
 *
 * Renderer-local copy of the @gugu/session-ui ChatTranscript wrapper, importing
 * createChatView and types directly from @gugu/session-chat-ui. This keeps ChatComposer
 * as the only @gugu/session-ui runtime import consumed by the desktop renderer.
 *
 * Uses React.createElement (no JSX) to avoid dual-JSX-runtime conflicts.
 * Creates a ChatView into the container div on mount and disposes on unmount.
 *
 * context + state must be created by the host via createChatContext /
 * createChatState before passing them in. This mirrors the CodeMirror
 * EditorState/EditorView split: the host owns the model (ChatState), this
 * component owns the DOM view.
 *
 * padTop is accepted as a prop and pushed reactively through setContentPadding.
 * padBottom is intentionally omitted: when `composer` is `'slot'`, ChatView's
 * internal ResizeObserver drives padBottom automatically. For non-slot usage,
 * call view.setContentPadding({ bottom: ... }) directly.
 *
 * commands / onReachStart / onAtBottomChange are pushed reactively so inline
 * callbacks do not go stale after React re-renders.
 */

import { metadataSeparator } from '@/i18n/format'
import { openCreditSettings } from '@/lib/billing/settingsDestination';
import { billingLinksAvailable } from '@/lib/appLinks';
import { useAccountCanPurchase } from '@/lib/billing/purchaseFact';
import type {
  ChatCommands,
  ChatContext,
  ChatLayout,
  ChatState,
  ChatView,
  ChatViewOptions,
} from '@gugu/session-chat-ui';
import { createElement, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives';
import { Hint } from '@/components/ui/Tooltip';
import { FailedSendStatus } from '@/components/chat/FailedSendStatus';
import { linkedFileReading } from '@/components/markdown/linkedFileReading';
import { chatFileMetadata } from '@/lib/fileMetadataReplica';
import { refreshFailure, useReplicas, valueOf } from '@/lib/replica';
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import { lendSessionFileReader } from '@/lib/sessionFileReaders';
import { readWholeOpenedFile } from '@/components/session-watch/opened-output-open';
import { mimeTypeFromName } from '@gugu/core/shared/imageMime.mjs';
import { offerSentMessageSlot } from '@/components/chat/sentMessageSlots';
import { guguReasonText, safeFailureLine } from '@renderer/features/sessions/gugu-reason';
import { guguReasonOf } from '@gugu/session-core/session-record/contract';
import { useTranslation } from 'react-i18next';
import { SentReplyQuote } from '@/components/chat/SentReplyQuote';
import { OneLineQuote } from '@/components/chat/OneLineQuote';
import { quoteLineText } from '@/components/chat/quoteLineText';
import { useQuotedMessages } from './use-quoted-messages';
import { toast } from '@renderer/lib/hooks/use-toast';
import { messageForUser } from '@/lib/userFacingError';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { platform } from '@/platform';
import { SurfaceShownContext } from '@/lib/retainedSurface';

const onCopyError = (error: unknown) => toast({ title: translateSessionMessage('session.copyFailed'), description: messageForUser(error), tier: 'error' });
const writeClipboardText = (text: string) => platform.writeClipboardText(text);

export type ChatTranscriptProps = Pick<
  ChatViewOptions,
  | 'stickToBottom'
  | 'composer'
  | 'composerPlacement'
  | 'contentOverlay'
  | 'class'
  | 'contentClass'
  | 'onReachStart'
  | 'onAtBottomChange'
  | 'onActiveUserMessageVisibilityChange'
> & {
  /** Global services singleton shared across conversations. */
  context: ChatContext;
  /** Per-conversation state (transcript + parse caches). */
  state: ChatState;
  /** Called once after the Solid root is mounted with the chat view handle. */
  onReady?: (view: ChatView) => void;
  /**
   * 这个 view 已经没了 —— dispose 之后调用一次。
   *
   * ⚠️ 宿主必须能听见这件事：留着一个已 dispose 的句柄比留 null 更糟，
   * `?.` 不再短路，调用会真的落到一个已释放的 Solid root 上（#4452）。
   */
  onDisposed?: () => void;
  style?: React.CSSProperties;
  className?: string;
  /**
   * Top padding (px) reserved inside the canvas for a pinned header. Pushed
   * reactively via setContentPadding so it can change without remounting.
   */
  padTop?: number;
  /** Drawn inside another page (the phone's thinking row / delivery card): no page gutter or page padding. */
  embedded?: boolean;
  /**
   * Command callbacks invoked by user interactions inside the transcript.
   * Pushed reactively so inline callbacks are never stale.
   */
  commands?: ChatCommands;
  /**
   * Transcript layout preset (#4874 「对话视图」). Applied to the shared
   * ChatContext, so every mounted transcript follows the same preference;
   * pushed reactively (no remount) and a no-op when unchanged.
   */
  layout?: ChatLayout;
};

type ChatUi = typeof import('@gugu/session-chat-ui');
let chatUi: ChatUi | null = null;
/**
 * session-chat-ui 只加载一次,之后同步拿。❌ 每挂一次都 `import()`:打包后的动态 import 带着预载包装,
 * 模块早已在内存里也要几百 ms 才回调(WebView 113 实测 350–600 ms)—— 手机思考行每挂一次都先空着、再撑开。
 */
export function loadChatUi(): Promise<ChatUi> {
  return chatUi ? Promise.resolve(chatUi) : import('@gugu/session-chat-ui').then((loaded) => (chatUi = loaded));
}

export function ChatTranscript(props: ChatTranscriptProps): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const shown = useContext(SurfaceShownContext);
  const canPurchase = useAccountCanPurchase();
  const popupLayer = useUiPortalContainer();
  const popupLayerRef = useRef(popupLayer);
  popupLayerRef.current = popupLayer;
  const popupContainer = useCallback(() => popupLayerRef.current, []);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  const viewRef = useRef<ChatView | null>(null);
  const [tooltips, setTooltips] = useState<TranscriptTooltip[]>([]);
  const onTooltipMount = useCallback<NonNullable<ChatCommands['onTooltipMount']>>(target => {
    setTooltips(current => [...current, target]);
    return () => setTooltips(current => current.filter(entry => entry !== target));
  }, []);

  // The line a reply's bubble opens with is the chat's one-line quote, its words written as every quoted line is.
  const { t } = useTranslation('messaging');
  const tRef = useRef(t);
  tRef.current = t;
  const quoteText = useCallback<NonNullable<ChatCommands['quoteLineText']>>((content, quoted) =>
    quoteLineText(tRef.current, { id: quoted.messageId ?? '', content, gone: quoted.gone, unloaded: quoted.unloaded }).text, []);
  const [quoteLines, setQuoteLines] = useState<TranscriptQuoteLine[]>([]);
  // A quoted message the transcript does not hold is read while its line shows (useQuotedMessages).
  const quotedShown = useQuotedMessages(useCallback(() => propsRef.current.state, []));
  const onQuoteLineMount = useCallback<NonNullable<ChatCommands['onQuoteLineMount']>>(target => {
    setQuoteLines(current => [...current, target]);
    const unread = target.messageId ? quotedShown(target.messageId) : undefined;
    return () => { unread?.(); setQuoteLines(current => current.filter(entry => entry !== target)); };
  }, [quotedShown]);

  const [inputFailures, setInputFailures] = useState<TranscriptInputFailure[]>([]);
  const onInputSendFailureMount = useCallback<NonNullable<ChatCommands['onInputSendFailureMount']>>(target => {
    setInputFailures(current => [...current, target]);
    return () => setInputFailures(current => current.filter(entry => entry !== target));
  }, []);

  // The chat files the painted blocks link, followed as the chat's file pill follows them (its live replica) while a
  // block links them: each answer, a file deleted later included, goes to the conversation's state, which builds the pill.
  const shownLinks = useRef(new Map<string, number>());
  const [fileLinks, setFileLinks] = useState<readonly string[]>([]);
  const onFileLinksShown = useCallback<NonNullable<ChatCommands['onFileLinksShown']>>(hrefs => {
    const count = (step: number) => {
      for (const href of hrefs) {
        const n = (shownLinks.current.get(href) ?? 0) + step;
        if (n > 0) shownLinks.current.set(href, n); else shownLinks.current.delete(href);
      }
      setFileLinks([...shownLinks.current.keys()]);
    };
    count(1);
    return () => count(-1);
  }, []);
  const fileReadings = useReplicas(chatFileMetadata, fileLinks.map(href => [parseGroupFileLink(href)?.itemId ?? ''] as [string]));
  useEffect(() => {
    fileLinks.forEach((href, index) => {
      const reading = fileReadings[index]!;
      if (reading.state !== 'unknown') propsRef.current.state.session.setFileReading(href, linkedFileReading(valueOf(reading) ?? null, refreshFailure(reading) !== null));
    });
  }, [fileLinks, fileReadings]);

  // What the agent sent to people: the slot each row reserves goes to the app's SentMessageBodyHost, which draws the
  // chat's own MessageBody there and reports its size back into this conversation's state.
  const onMessageBodyMount = useCallback<NonNullable<ChatCommands['onMessageBodyMount']>>(({ root, message }) => offerSentMessageSlot({
    root, message, commands: () => propsRef.current.commands,
    onSize: size => propsRef.current.state.session.setBodySize(message.id, size),
  }), []);
  // A file the agent handed its owner is read where its session keeps it, by the session's own file read.
  useEffect(() => {
    const commands = props.commands;
    const sessionId = commands?.conversationAgentSession?.(), read = commands?.readConversationFile;
    if (!sessionId || !read) return;
    return lendSessionFileReader(sessionId, {
      whole: async path => new Blob([await readWholeOpenedFile({ read, conversationId: sessionId, path })], { type: mimeTypeFromName(path) ?? '' }),
      chunk: (path, offset, length) => read({ conversationId: sessionId, path, offset, length }),
    });
  }, [props.commands]);

  // A warm module mounts before first paint. A lazy import reads the latest session after it resolves.
  // ❌ Deferring a warm mount would paint an empty frame, then grow the transcript again (owner 10-12「进去就颤两下」, WebView 113 measured +27 px).
  useLayoutEffect(() => {
    if (!ref.current) return;
    let disposed = false;
    let createdView: ChatView | null = null;

    const create = ({ createChatView }: ChatUi) => {
      const parent = ref.current;
      if (disposed || !parent) return;
      // AcpChatPanel reuses this transcript across sessions. A switch during lazy load runs the state effect
      // before the view exists, so capturing old props would mount the wrong body under the new title indefinitely.
      // Windows CDP A/B: with a 5 s chunk delay and ~120 ms switch, old code showed ALPHA under BRAVO; reading
      // the current props showed BRAVO. Switching after 7 s worked both ways.
      const current = propsRef.current;
      const view = createChatView({
        parent, shown: shownRef.current, context: current.context, state: current.state,
        composer: current.composer, composerPlacement: current.composerPlacement, contentOverlay: current.contentOverlay,
        stickToBottom: current.stickToBottom, padTop: current.padTop, embedded: current.embedded,
        class: current.class ? 'gg-scroll-top-fade ' + current.class : 'gg-scroll-top-fade', contentClass: current.contentClass,
        commands: transcriptCommands({ popupContainer, onTooltipMount, onQuoteLineMount, quoteLineText: quoteText, onInputSendFailureMount, onMessageBodyMount, onFileLinksShown }, current.commands),
        onReachStart: current.onReachStart ? () => propsRef.current.onReachStart?.() : undefined,
        onAtBottomChange: current.onAtBottomChange ? bottom => propsRef.current.onAtBottomChange?.(bottom) : undefined,
        onActiveUserMessageVisibilityChange: current.onActiveUserMessageVisibilityChange
          ? visible => propsRef.current.onActiveUserMessageVisibilityChange?.(visible) : undefined,
        onViewMounted: view => propsRef.current.onReady?.(view),
      });
      createdView = view;
      viewRef.current = view;
    };
    if (chatUi) create(chatUi);
    else void loadChatUi().then(create);

    return () => {
      disposed = true;
      const hadView = createdView !== null;
      createdView?.dispose();
      viewRef.current = null;
      if (hadView) propsRef.current.onDisposed?.();
    };
  }, [popupContainer, onTooltipMount, onQuoteLineMount, quoteText, onInputSendFailureMount, onMessageBodyMount, onFileLinksShown]);

  useLayoutEffect(() => {
    viewRef.current?.setShown(shown);
  }, [shown]);

  // Swap the underlying ChatState when props.state identity changes (setModel path).
  // The view handle, composer slot, and commands remain stable across swaps.
  useEffect(() => {
    viewRef.current?.setModel(props.state);
  }, [props.state]);

  useEffect(() => { viewRef.current?.setContentPadding({ top: props.padTop }); }, [props.padTop]);

  // Push command callbacks reactively so inline functions are never stale.
  useEffect(() => {
    viewRef.current?.setCommands(transcriptCommands({ popupContainer, onTooltipMount, onQuoteLineMount, quoteLineText: quoteText, onInputSendFailureMount, onMessageBodyMount, onFileLinksShown }, props.commands));
  }, [popupContainer, onTooltipMount, onQuoteLineMount, quoteText, onInputSendFailureMount, onMessageBodyMount, onFileLinksShown, props.commands, canPurchase]);

  // Layout lives on the process-long context (measurement-coupled), not on the
  // view: applying it here rather than at createChatView keeps the preference
  // in effect across model swaps and for transcripts mounted later.
  useEffect(() => {
    if (props.layout !== undefined) {
      props.context.setLayout(props.layout);
    }
  }, [props.context, props.layout]);

  return createElement(Fragment, null, createElement('div', {
    ref,
    style: { height: '100%', ...props.style },
    className: props.className,
  }), tooltips.map(renderTranscriptTooltip), quoteLines.map((entry, index) => renderTranscriptQuoteLine(entry, index, props.state)), inputFailures.map(entry =>
    createPortal(createElement(FailedSendStatus, {
      reason: entry.error,
      label: entry.discardable === false ? translateSessionMessage('transcript.syncFailed') : [translateSessionMessage('transcript.sendFailed'), safeFailureLine(entry.reason ?? entry.error ?? '').slice(0, 160)].filter(Boolean).join(metadataSeparator()),
      onRetry: entry.retryable ? () => propsRef.current.commands?.onRetrySend?.(entry.itemId) : undefined,
      onDiscard: entry.discardable === false ? undefined : () => propsRef.current.commands?.onDiscardSend?.(entry.itemId),
    }), entry.root, entry.itemId)
  ));
}

type TranscriptTooltip = Parameters<NonNullable<ChatCommands['onTooltipMount']>>[0];
type TranscriptInputFailure = Parameters<NonNullable<ChatCommands['onInputSendFailureMount']>>[0];
type TranscriptQuoteLine = Parameters<NonNullable<ChatCommands['onQuoteLineMount']>>[0];
type TranscriptMountCommands = Pick<ChatCommands, 'popupContainer' | 'onTooltipMount' | 'onQuoteLineMount' | 'quoteLineText' | 'onInputSendFailureMount' | 'onMessageBodyMount' | 'onFileLinksShown'>;

function transcriptCommands(mountCommands: TranscriptMountCommands, commands: ChatCommands | undefined): ChatCommands {
  return {
    onCopyError,
    // Read-only transcripts also receive typed refusals. Interactive sessions supply their actions below.
    describeRefusal: (reason, detail) => ({ text: guguReasonText(guguReasonOf(reason), translateSessionMessage, null, detail) }),
    ...mountCommands,
    ...commands,
    onRechargeCredits: billingLinksAvailable() ? commands?.onRechargeCredits ?? openCreditSettings : undefined,
    writeClipboardText,
  };
}

function renderTranscriptTooltip(entry: TranscriptTooltip, index: number) {
  return createPortal(createElement(Hint, { label: entry.text, side: 'top', children:
    createElement('span', { style: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' } }, entry.text),
  }), entry.root, String(index));
}

function renderTranscriptQuoteLine(entry: TranscriptQuoteLine, index: number, state: ChatState) {
  if (entry.sentReply) {
    const key = 'sent:' + entry.sentReply.messageId;
    return createPortal(createElement(SentReplyQuote, {
      ...entry.sentReply, label: entry.label,
      onLine: ({ sender, text }) => state.session.setQuotedMessage(key, { from: sender, fromId: null, content: text, gone: false }),
    }), entry.root, key);
  }
  return createPortal(createElement(OneLineQuote, { variant: 'inline', mine: entry.mine, sender: entry.sender, text: entry.text,
    label: entry.label, onOpen: entry.onOpen }), entry.root, `quote-${index}`);
}

// Re-export imperative types so consumers don't need to import from @gugu/session-chat-ui directly.
export type {
  ChatView,
  ChatCommands,
} from '@gugu/session-chat-ui';
