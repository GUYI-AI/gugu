import { connectDeliveredMessagePresentation, deliveredVideo, heldDeliveredAttachment, openTranscriptImage, resolveDeliveredAttachment } from './delivered-message-presentation';
import { openDiagramViewer } from '@/lib/imageViewer';
import { htmlRenderPageServer } from '@/components/preview/html-render-page';
import { showZoomRatio } from '@/components/preview/file-content-zoom';
import { rendererLogger } from '@/lib/log';
import { nativeChatAppearance } from './native-chat-appearance.css';
import { VoiceChatComposer as ChatComposer } from '@/components/chat/VoiceChatComposer';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { readsKeyboardInset } from '@gugu/session-ui/react/primitives';
import { ChatTranscript, type ChatTranscriptProps } from './chat-transcript';
import { ConversationCreditNotice } from '@/components/chat/ConversationCreditNotice';
import type { ChatView } from '@gugu/session-chat-ui';
import { ThreadScrollToBottom } from '@renderer/lib/ui/assistant-ui/thread-scroll-to-bottom';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { useLocale } from '@/i18n';

/** Every agent conversation uses the project page's transcript and composer. Hosts own data and navigation. */
type AgentConversationViewProps = ChatTranscriptProps & {
  composerContent?: ReactNode;
  historySyncLabel?: string;
  onHistorySyncCommit?: (shown: boolean) => void;
  shown?: boolean;
  onVisibleItems?: (ids: readonly string[]) => void;
  /**
   * The transcript is showing a stretch of older history rather than the conversation's end: the scroll-to-bottom
   * button stays up at that stretch's own bottom too, and takes the reader back to the newest turn through this.
   */
  onReturnToLatest?: () => void;
};

type TranscriptCommands = NonNullable<ChatTranscriptProps['commands']>;
type VisibleItems = NonNullable<AgentConversationViewProps['onVisibleItems']>;

function conversationCommands(hostCommands: ChatTranscriptProps['commands']): TranscriptCommands {
  const resolveAttachment: NonNullable<ChatTranscriptProps['commands']>['resolveAttachment'] = attachment =>
    /^gugu-(message-)?file:\/\//.test(attachment.id) ? resolveDeliveredAttachment(attachment.id) : hostCommands?.resolveAttachment?.(attachment) ?? Promise.resolve(null);
  return { ...hostCommands, onViewSvg: openDiagramViewer, servePage: htmlRenderPageServer(), showZoom: showZoomRatio, resolveAttachment, heldAttachment: attachment => heldDeliveredAttachment(attachment.id), resolveVideo: deliveredVideo,
    // A picture opens in the shared viewer here, for every host; a file goes to its host.
    onViewAttachment: arg => arg.attachment.kind === 'file' ? hostCommands?.onViewAttachment?.(arg)
      : openTranscriptImage(arg.attachment, arg.thumb, resolveAttachment, arg.onPreview),
  };
}

const readableRows = '[data-agent-conversation-message], [data-folded-read-ids]';

function isReadableTranscriptRow(element: Element, host: HTMLDivElement, slot: HTMLElement | null, requiresComposerSlot: boolean) {
  const viewport = host.getBoundingClientRect();
  if (requiresComposerSlot && (!slot || slot.getBoundingClientRect().height <= 0)) return false;
  const process = element.closest('[data-slot="conversation-process-steps"]')?.getBoundingClientRect();
  const top = process ? Math.max(viewport.top, process.top) : viewport.top;
  const bottom = Math.min(viewport.bottom, slot ? slot.getBoundingClientRect().top : viewport.bottom, process?.bottom ?? viewport.bottom);
  const body = element.querySelector('[data-user-card], [data-attachment-chip]') ?? element;
  const content = body.getBoundingClientRect();
  // A covered short bubble has not been read. A reply taller than the
  // viewport becomes eligible when its end reaches the readable region.
  return bottom > top && content.width > 0 && content.height > 0 && content.bottom > top && content.bottom <= bottom
    && (content.top >= top || content.height > bottom - top)
    && content.right > viewport.left && content.left < viewport.right;
}

function createReadReporter(host: HTMLDivElement, slot: HTMLElement | null, requiresComposerSlot: boolean, onVisibleItems: VisibleItems) {
  let observing = true;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const candidates = new Map<Element, { geometry: string; since: number }>();
  const report = (elements: readonly Element[]) => {
    if (!observing || document.visibilityState === 'hidden') return;
    const ids: string[] = [];
    for (const element of elements) {
      if (!isReadableTranscriptRow(element, host, slot, requiresComposerSlot)) { candidates.delete(element); continue; }
      const rect = element.getBoundingClientRect();
      const foldedIds = element.getAttribute('data-folded-read-ids');
      const geometry = `${rect.top}/${rect.bottom}/${slot?.getBoundingClientRect().top ?? ''}/${foldedIds ?? ''}`;
      const candidate = candidates.get(element);
      if (!candidate || candidate.geometry !== geometry) candidates.set(element, { geometry, since: performance.now() });
      else if (performance.now() - candidate.since >= 250) {
        const id = element.getAttribute('data-agent-conversation-message');
        if (id) ids.push(id);
        if (foldedIds) ids.push(...JSON.parse(foldedIds) as string[]);
      }
    }
    if (settle === undefined && elements.some(element => { const candidate = candidates.get(element); return candidate && performance.now() - candidate.since < 250; })) settle = setTimeout(() => {
      settle = undefined;
      report([...host.querySelectorAll(readableRows)]);
    }, 260);
    if (ids.length) onVisibleItems(ids);
  };
  return {
    report,
    active: () => observing,
    stop() {
      observing = false;
      clearTimeout(settle);
    },
  };
}

function createReadObserver(host: HTMLDivElement, slot: HTMLElement | null, report: (elements: readonly Element[]) => void, schedule: () => void) {
  let seen = new WeakSet<Element>();
  let observer: IntersectionObserver;
  const observe = () => host.querySelectorAll(readableRows).forEach(element => {
    if (!seen.has(element)) { seen.add(element); observer.observe(element); }
  });
  const resetObserver = () => {
    const rect = host.getBoundingClientRect();
    const bottom = slot ? Math.min(rect.bottom, slot.getBoundingClientRect().top) : rect.bottom;
    observer?.disconnect();
    seen = new WeakSet();
    observer = new IntersectionObserver(entries => {
      report(entries.filter(entry => entry.isIntersecting && entry.intersectionRect.height > 0).map(entry => entry.target));
    }, { root: host, rootMargin: `0px 0px -${Math.max(0, rect.bottom - bottom)}px 0px`, threshold: Number.EPSILON });
    observe();
    schedule();
  };
  return {
    reset: resetObserver,
    observeNew: observe,
    reobserve(element: Element) {
      observer.unobserve(element);
      observer.observe(element);
    },
    disconnect: () => observer.disconnect(),
  };
}

function watchReadableRows(host: HTMLDivElement, slot: HTMLElement | null, requiresComposerSlot: boolean, onVisibleItems: VisibleItems) {
  const reporter = createReadReporter(host, slot, requiresComposerSlot, onVisibleItems);
  let frame = 0;
  // A virtual row can already intersect before its anchored body is laid out.
  // Read again after layout changes, even if the person does not scroll.
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      reporter.report([...host.querySelectorAll(readableRows)]);
    });
  };
  const readObserver = createReadObserver(host, slot, reporter.report, schedule);
  readObserver.reset();
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(readObserver.reset);
  resize?.observe(host);
  if (slot) resize?.observe(slot);
  const mutations = new MutationObserver(records => {
    for (const record of records) if (record.type === 'attributes' && (record.target as Element).matches(readableRows)) { readObserver.reobserve(record.target as Element); }
    readObserver.observeNew();
    schedule();
  });
  mutations.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-agent-conversation-message', 'data-folded-read-ids', 'style'] });
  readObserver.observeNew();
  const visibleAgain = () => {
    if (!reporter.active() || document.visibilityState === 'hidden') return;
    host.querySelectorAll(readableRows).forEach(readObserver.reobserve);
    schedule();
  };
  document.addEventListener('visibilitychange', visibleAgain);
  host.addEventListener('scroll', schedule, true);
  return () => {
    reporter.stop();
    cancelAnimationFrame(frame);
    host.removeEventListener('scroll', schedule, true);
    document.removeEventListener('visibilitychange', visibleAgain);
    mutations.disconnect();
    resize?.disconnect();
    readObserver.disconnect();
  };
}

export function AgentConversationView({ layout, composerContent, historySyncLabel, onHistorySyncCommit, shown = true, onVisibleItems, style, className, onReady, onReturnToLatest, ...props }: AgentConversationViewProps) {
  useLocale(); // Keep the recovery control in the current UI language.
  const root = useRef<HTMLDivElement>(null);
  const view = useRef<ChatView | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // The composer's slot gives its own bottom room to the keyboard (phone-conversation.css).
  useLayoutEffect(() => readsKeyboardInset(slot), [slot]);
  useLayoutEffect(() => {
    if (shown && slot?.isConnected) onHistorySyncCommit?.(!!historySyncLabel);
  }, [historySyncLabel, onHistorySyncCommit, shown, slot]);
  const hostCommands = props.commands;
  // Composer-only renders must not republish commands and remeasure history.
  const commands = useMemo(() => conversationCommands(hostCommands), [hostCommands]);
  useEffect(() => {
    if (!props.state?.session?.publishDeliveredMessages) return;
    return connectDeliveredMessagePresentation(props.state, async (id, signal) => {
      const [{ chatService }, { getCurrentAuthUserId }] = await Promise.all([import('@/lib/chat'), import('@/lib/supabase')]);
      return chatService.getMessageById(id, await getCurrentAuthUserId(), signal);
    }, (messageId, error) => rendererLogger('chat/delivery-presentation').warn({ messageId, error }, 'Could not load original message'));
  }, [props.state]);
  const hasComposerContent = !!composerContent;
  useEffect(() => {
    const host = root.current;
    if (!host || !shown || !onVisibleItems) return;
    return watchReadableRows(host, slot, hasComposerContent || props.composer === 'slot', onVisibleItems);
  }, [shown, onVisibleItems, slot, hasComposerContent, props.composer]);
  return <div ref={root} data-agent-conversation="" className={`${className ?? 'relative min-h-0 flex-1'} ${nativeChatAppearance}`} style={style}>
    <ChatTranscript stickToBottom {...props}
      composer={composerContent ? 'slot' : props.composer}
      commands={commands}
      onReady={ready => { view.current = ready; setSlot(ready.composerSlot); onReady?.(ready); }}
      onAtBottomChange={bottom => { setAtBottom(bottom); props.onAtBottomChange?.(bottom); }}
      onDisposed={() => { view.current = null; setSlot(null); setAtBottom(true); props.onDisposed?.(); }}
      layout={{ preset: 'double', userGutter: 0, ...layout, agentConversation: true }} style={{ position: 'absolute', inset: 0 }} />
    {slot ? createPortal(<>{composerContent}<ThreadScrollToBottom atBottom={atBottom && !onReturnToLatest}
      label={translateSessionMessage('chat.scrollToBottom')} syncLabel={historySyncLabel}
      onScrollToBottom={onReturnToLatest ?? (() => view.current?.scrollToBottom({ behavior: 'smooth' }))} /></>, slot) : null}
  </div>;
}

export function AgentConversationComposer(props: ComponentProps<typeof ChatComposer>) {
  return <><ConversationCreditNotice modelOptionId={props.selectedModel} /><ChatComposer hideLockedAgent agentLocked {...props} /></>;
}
