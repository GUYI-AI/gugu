/** @jsxImportSource solid-js */
import { PasswordRequestCard, passwordCardHeight } from './PasswordRequestCard';
import { passwordRequest } from '@session-chat/state/message-presentation';
import { conversationSpeaker, messageReplyReference } from '@session-chat/state/conversation-density';
import { Index, Show, createMemo } from 'solid-js';
import { conversationHeaderLayout } from './conversation-header-layout';
export { conversationDestinationLayout } from './conversation-destination';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useSelfIdentity, shownSender, isSelfAddress } from '@session-chat/lib/self-identity';
import { useChatTranslator } from '@session-chat/localization';
import { useChatName } from '@session-chat/lib/chat-name';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { turnProcessExpanded } from '@session-chat/state/turn-fold';
import { rowTranslator } from '../readable-label';
import { processRowHeight, backgroundPillLayout } from './process-row-layout';
import { ConversationProcess } from './ConversationProcess';
import { SenderName } from './SenderName';
import { conversationAgentTarget, messageSenderTarget, type MessageSenderTarget } from '@session-chat/lib/sender-target';
import { BackgroundTasksList, measuredBackgroundListHeight } from '../background-tasks/background-tasks-parts';
import { runningText } from '@session-chat/styles/effects.css';
import { BACKGROUND_TASKS_TOGGLE } from '@session-chat/state/flatten';
import { segmentItem } from './DeliveryCard';
import { isMessageEditing } from './message-editor-metrics';
import { UserMessageCard } from './UserMessageCard';
import { rvAttributes, saidMarker } from '@session-chat/state/rv-marker';
import { CONVERSATION_EXPAND_H, CONVERSATION_FOOTER_H, conversationBubbleKey, conversationCanCollapse, conversationTailLane } from './conversation-body';
export { isConversationMessage } from './conversation-body';
import { ConversationNarration, conversationNarrationHeight } from './ConversationNarration';
import { measureUserMessage } from './user-message-metrics';
import { conversationGaps } from '@session-chat/core/spacing';
import { actionGap, conversationGutter, userMessageActionsHeight, type MessageVars } from './metrics';
import { conversationRoot, conversationHeader, conversationHeadBreak, conversationName, conversationTime, conversationProcessButton, conversationProcessChevron, conversationTimeSeparator } from './conversation-message.css';

import { CONVERSATION_PREVIEW_MAX_H, USER_PREVIEW_MAX_H } from '@session-chat/components/engine/row-metrics';

function conversationContext(ctx: MeasureCtx, item: ChatMessage): MeasureCtx {
  return { ...ctx,
    expandedId: ctx.latestConversationMessageId === item.id || ctx.expanded(conversationBubbleKey(item)) ? item.id : null,
    theme: { ...ctx.theme, layout: { ...ctx.theme.layout, preset: 'double', userGutter: conversationGutter(ctx.width) } } };
}

function conversationVars(item: ChatMessage, vars: MessageVars): MessageVars {
  // A person's message folds sooner than a reply: about five lines (owner 2026-11-07, 「折叠的 threshold 压小一点」).
  const [chars, lines, cap] = item.role === 'user' ? [200, 5, USER_PREVIEW_MAX_H] : [700, 10, CONVERSATION_PREVIEW_MAX_H];
  const long = !item.conversationFull && (item.text.length > chars || item.text.split('\n').length > lines);
  return { ...vars, footerH: CONVERSATION_FOOTER_H, collapsedMaxH: long ? cap : Number.MAX_SAFE_INTEGER, expandedMaxH: Number.MAX_SAFE_INTEGER };
}

function segments(item: ChatMessage): ChatMessage[] {
  const batch = item.guguDelivery?.segments;
  return batch && batch.length > 1 ? batch.map((segment, index) => {
    const reply = segment.facts?.replyTo;
    return { ...segmentItem(item, segment, index), conversationReply: reply ? {
      itemId: reply.messageId.replace(/^msg:/, ''), messageId: reply.messageId.replace(/^msg:/, ''), text: reply.preview ?? '',
      ...(reply.from ? { from: reply.from } : {}), ...(reply.fromId ? { fromId: reply.fromId } : {}), unloaded: true,
    } : undefined, conversationPreviousSpeaker: index ? conversationSpeaker(segmentItem(item, batch[index - 1]!, index - 1)) : item.conversationPreviousSpeaker };
  }) : [item];
}

type BodyHeight = (item: ChatMessage, ctx: MeasureCtx, vars: MessageVars) => number;

/** `bodyHeight` sizes each bubble's body: measured for the row's height, or the row's cheap estimate (estimateUserMessage). */
export function conversationMessageHeight(item: ChatMessage, ctx: MeasureCtx, vars: MessageVars, bodyHeight: BodyHeight = measureUserMessage): number {
  return segments(item).reduce((height, segment, index) => height + singleHeight(segment, ctx, vars, bodyHeight) + (index ? conversationGaps(ctx.theme.layout?.phone).utterance : 0), 0);
}

function conversationSenderName(item: ChatMessage, ctx: MeasureCtx): string {
  const self = ctx.selfIdentity ?? null, t = rowTranslator(ctx);
  if (item.role === 'assistant') return ctx.commands?.conversationAgentName?.() ?? 'Agent';
  const sender = item.guguDelivery?.segments.at(0)?.facts;
  if (!sender) return self?.displayName ?? t('transcript.deliveryUnknownSender');
  if (isSelfAddress(sender.fromId, self) && self?.displayName?.trim()) return self.displayName.trim();
  return shownSender(sender.from, sender.fromId, self) ?? t('transcript.deliveryUnknownSender');
}
function replySenderLabel(quote: NonNullable<ChatMessage['conversationReply']>, ctx: MeasureCtx) {
  const self = ctx.selfIdentity ?? null, t = rowTranslator(ctx);
  const sender = isSelfAddress(quote.fromId ?? null, self) && self?.displayName?.trim() ? self.displayName.trim() : shownSender(quote.from ?? null, quote.fromId ?? null, self);
  return [quote.chatId ? ctx.chatName?.(quote.chatId) : null,
    quote.self ? ctx.commands?.conversationAgentName?.() ?? null : sender]
    .filter((part): part is string => Boolean(part?.trim())).join(t('metadata.separator'));
}
/** The line a reply's bubble opens with (@@@conversation-quote-line): who said the quoted message, and its words as the host writes a quoted message. */
function conversationQuoteLine(item: ChatMessage, ctx: MeasureCtx): MeasureCtx['quoteLine'] {
  const reference = messageReplyReference(item);
  if (!reference) return undefined;
  // A receipt identifies a reply, not its original. Never send a short reference to a UUID-only reader.
  const sent = item.sentReplyTo && item.sentMessages?.[0];
  if (sent && ctx.commands?.onQuoteLineMount) {
    const line = ctx.quotedMessage?.('sent:' + sent.id);
    return { sender: line?.from ?? null, text: line?.content ?? rowTranslator(ctx)('transcript.showOriginalMessage') };
  }
  // A quoted message this transcript does not hold is read by the host (`messageId`): its sender and words fill what the
  // reference lacks. Until then, or when it cannot be read, it is only not here: ❌ never drawn as gone.
  const messageId = reference.unloaded && reference.messageId ? reference.messageId : undefined;
  const read = messageId ? ctx.quotedMessage?.(messageId) : undefined;
  const quote = read ? { ...reference, text: reference.text || read.content,
    ...(reference.from || reference.fromId ? {} : { from: read.from ?? undefined, fromId: read.fromId ?? undefined }) } : reference;
  const text = ctx.commands?.quoteLineText?.(quote.text, { messageId: quote.messageId, gone: read?.gone, unloaded: quote.unloaded }) ?? quote.text;
  return { sender: replySenderLabel(quote, ctx) || null, text, ...(messageId ? { messageId } : {}) };
}
function headerLayout(item: ChatMessage, ctx: MeasureCtx) {
  return conversationHeaderLayout(item, ctx, conversationSenderName(item, ctx));
}

/** How far below the top of a conversation message its bubble starts: the header line drawn above it (a delivered message's sender name). */
function conversationBubbleTop(item: ChatMessage, ctx: MeasureCtx): number {
  return item.conversationPart === 'body' ? 0 : headerLayout(item, ctx).height;
}

function singleHeight(item: ChatMessage, ctx: MeasureCtx, vars: MessageVars, bodyHeight: BodyHeight): number {
  if (item.conversationNarration) return conversationNarrationHeight(item, ctx);
  if (item.conversationPart === 'head') {
    const head = headerLayout(item, ctx);
    return head.height + backgroundHeight(item, ctx);
  }
  const header = conversationBubbleTop(item, ctx);
  const password = passwordRequest(item);
  if (password) return header + passwordCardHeight(password);
  const bodyVars = conversationVars(item, vars);
  // 时间、复制、编辑那一行照原气泡画在气泡下面(owner 定稿 0 号图);没有正文就没有气泡,也不留这一行。
  const bodyCtx = { ...conversationContext(ctx, item), quoteLine: conversationQuoteLine(item, ctx) };
  const body = bodyHeight(item, bodyCtx, bodyVars);
  // 折着 ⇔ 展开量出来比现在高;那时气泡下面多一行「展开全文」。
  const folded = bodyCtx.expandedId !== item.id && !isMessageEditing(item.id, ctx) && bodyHeight(item, { ...bodyCtx, expandedId: item.id }, bodyVars) > body;
  const lane = conversationTailLane(item, conversationCanCollapse(item, ctx));
  const actions = lane !== 'none' || isMessageEditing(item.id, ctx) ? 0 : userMessageActionsHeight(bodyVars, actionGap(bodyCtx.theme.layout));
  return header + body - actions + (folded ? CONVERSATION_EXPAND_H : 0) + (item.role === 'assistant' && item.conversationProcess ? backgroundHeight(item, ctx) : 0);
}

/** 后台任务挂在这条过程行上、单子又展开着 ⇒ 多出单子的高(挂在哪由 ChatRoot 算,见 MeasureCtx.background)。 */
export function backgroundHeight(item: { id: string }, ctx: MeasureCtx): number {
  const background = ctx.background;
  if (!background || background.ownerId !== item.id || !background.expanded) return 0;
  return measuredBackgroundListHeight(background.commands, background.subagents, ctx);
}

/** Agent-centered view: assistant left, every incoming actor right. */
export function ConversationMessage(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  // 中途说的话:步骤之间一行灰字,放不下就省略(设计稿 0 号「五路排查都回来了……」)。
  // 同一条在跑完时会变成回复气泡(同一个 id),所以用 <Show> 跟着数据换,❌ 组件里一次性 if。
  return <Show when={!props.data.conversationNarration} fallback={
    <ConversationNarration data={props.data} ctx={props.ctx} />
  }>
    <Show when={(props.data.guguDelivery?.segments.length ?? 0) > 1} fallback={<SingleConversationMessage {...props} />}>
      <Index each={segments(props.data)}>{(segment, index) => <div style={{ 'margin-top': index ? `${conversationGaps(props.ctx.measureCtx?.().theme.layout?.phone).utterance}px` : '0' }}><SingleConversationMessage {...props} data={segment()} /></div>}</Index>
    </Show>
  </Show>;
}

function SingleConversationMessage(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const self = useSelfIdentity();
  const commands = useCommands();
  const translate = useChatTranslator();
  const chatName = useChatName();
  const subject = () => props.data.role === 'assistant';
  const measuredCtx = () => ({ ...props.ctx.measureCtx!(), selfIdentity: self(), commands: commands(), translate, chatName });
  const name = () => conversationSenderName(props.data, measuredCtx());
  const head = createMemo(() => headerLayout(props.data, measuredCtx()));
  const senderTarget = (): MessageSenderTarget | null => {
    if (subject()) return conversationAgentTarget({ sessionId: commands().conversationAgentSession?.(), userId: commands().conversationAgentUserId?.() });
    const facts = props.data.guguDelivery?.segments.at(0)?.facts;
    return facts ? messageSenderTarget(facts) : conversationAgentTarget({ userId: self()?.userId });
  };
  const bodyCtx: RenderCtx = { ...props.ctx, measureCtx: () => ({ ...conversationContext(props.ctx.measureCtx!(), props.data), quoteLine: conversationQuoteLine(props.data, measuredCtx()) }) };
  return <div class={conversationRoot} data-agent-conversation-message={props.data.id} data-side={subject() ? 'left' : 'right'}
    data-conversation-part={props.data.conversationPart} {...rvAttributes(saidMarker(props.data))}>
    <Show when={props.data.conversationPart !== 'body' && head().height > 0}>
    <div class={conversationHeader} style={{ height: `${head().height}px`, 'column-gap': `${head().gap}px`, 'padding-bottom': `${head().gapBelow}px` }}>
      <Show when={head().name}>{label => <SenderName class={conversationName} name={label().text} target={senderTarget()} style={{ 'max-width': `${head().nameLimit}px` }} />}</Show>
      <Show when={head().wrap}><span class={conversationHeadBreak} aria-hidden="true" /></Show>
      <Show when={subject() && props.data.conversationProcess}>{process =>
        <div class={conversationTime} style={{ width: `${head().processWidth}px`, height: `${processRowHeight(props.data.id, process(), head().processCtx)}px` }}>
          <ConversationProcess measureCtx={() => head().processCtx} process={process()} anchorId={props.data.id} expanded={turnProcessExpanded(process().live, props.ctx.viewState.isCollapsed(process().toggleId ?? process().id))} />
          <ProcessBackgroundPill ownerId={props.data.id} ctx={{ ...props.ctx, measureCtx: () => head().processCtx }} />
        </div>
      }</Show>
    </div>
    </Show>
    <Show when={subject() && props.data.conversationProcess}>
      <ProcessBackgroundList ownerId={props.data.id} ctx={props.ctx} />
    </Show>
    <Show when={props.data.conversationPart !== 'head'}>
      <Show when={passwordRequest(props.data)} fallback={<UserMessageCard data={props.data} ctx={bodyCtx} vars={conversationVars(props.data, props.vars)} conversation sender={name}
        quoteItemId={messageReplyReference(props.data)?.itemId} />}>{request => <PasswordRequestCard request={request()} />}</Show>
    </Show>
  </div>;
}

function attachedBackground(ownerId: string, ctx: RenderCtx) {
  const attached = ctx.measureCtx?.().background;
  return attached && attached.ownerId === ownerId ? attached : null;
}

/** 还在跑的后台任务与过程行同一行(owner 2026-10-27 原型):回复的头、只有过程的那一行(turn-process)都用这一颗。 */
export function ProcessBackgroundPill(props: { ownerId: string; ctx: RenderCtx }) {
  return <Show when={attachedBackground(props.ownerId, props.ctx)}>{sessions =>
    <span style={{ display: 'inline-flex', 'align-items': 'center', gap: '9px', 'margin-left': '-9px', 'padding-left': '9px', 'box-sizing': 'border-box' }}>
      <span class={conversationTimeSeparator} aria-hidden="true" />
      <button type="button" class={conversationProcessButton} data-slot="background-tasks-pill"
        style={{ width: `${backgroundPillLayout(props.ownerId, props.ctx.measureCtx!())!.width}px`, height: `${backgroundPillLayout(props.ownerId, props.ctx.measureCtx!())!.height}px` }}
        data-collapse-id={BACKGROUND_TASKS_TOGGLE} data-collapse-anchor={props.ownerId} aria-expanded={sessions().expanded}>
        {/* The text slot is the measured width and nothing more: it must not shrink below its own content. A rendering a
            hair wider than the canvas measure (another font, another pixel ratio) would otherwise wrap the last glyph, and
            the second line spills out of this one-line box over the process header above it. */}
        <span class={runningText} style={{ 'white-space': 'pre-wrap', 'line-height': '22px', 'flex-shrink': 0 }}>{backgroundPillLayout(props.ownerId, props.ctx.measureCtx!())!.text}</span>
        <span class={conversationProcessChevron} aria-hidden="true">›</span>
      </button>
    </span>
  }</Show>;
}

/** 单子就地展开在过程行下面(高度见 `backgroundHeight`)。 */
export function ProcessBackgroundList(props: { ownerId: string; ctx: RenderCtx }) {
  return <Show when={attachedBackground(props.ownerId, props.ctx)?.expanded ? attachedBackground(props.ownerId, props.ctx) : null}>{sessions =>
    <BackgroundTasksList commands={sessions().commands} subagents={sessions().subagents} measureCtx={props.ctx.measureCtx!} anchorId={props.ownerId} />
  }</Show>;
}
