/** @jsxImportSource solid-js */
import { presentedMessage } from '@session-chat/state/delivery-presentation';
import { rowTranslator } from '../readable-label';
import { ConversationMessage, conversationMessageHeight, isConversationMessage } from './ConversationMessage';
import { StreamContext } from '@session-chat/components/contexts/StreamContext';
import { BlockStackView } from '@session-chat/components/primitives/BlockStackView';
import { CopyButton } from '@session-chat/components/primitives/CopyButton';
import { proseLinesHeight } from '@session-chat/components/rows/markdown/html/layout';
import type { StackLayout } from '@session-chat/core/compose';
import type { MeasureCtx, Measured, RenderCtx } from '@session-chat/core/define';
import { layoutBlockStack } from '@session-chat/core/layout/block-stack';
import type { Block } from '@session-chat/core/markdown/document';
import { blocksPlainText } from '@session-chat/core/markdown/plain-text';
import { defineUnit } from '@session-chat/core/units';
import { useChatTranslator } from '@session-chat/localization';
import { For, Show, createMemo } from 'solid-js';
import { BranchNotice, branchNoticeHeight, isBranchNotice } from './BranchNotice';
import { ScheduledPrompt, isScheduledPrompt, scheduledPromptHeight, scheduledPromptParts } from './ScheduledPrompt';
import type { ChatMessage } from '@session-chat/model';

import {
  effectiveMessageVars,
  type MessageVars,
} from './metrics';
import { InputSendStatus, inputSendStatusHeight } from './InputSendStatus';
import { UserMessageCard } from './UserMessageCard';
import { estimateUserMessage, measureUserMessage } from './user-message-metrics';
import { DELIVERY_VARS, DeliveryCard, estimateDelivery, measureDelivery } from './DeliveryCard';
import { messageBlocks, messageReceipt, passwordRunResult, receiptText } from '@session-chat/state/message-presentation';
import { passwordCardHeight } from './PasswordRequestCard';
import { PasswordRunCard } from './PasswordRunCard';
import {
  HOOK_NOTICE_VARS,
  HookNoticeCard,
  estimateHookNotice,
  measureHookNotice,
} from './HookNoticeCard';
import {
  assistantOuter,
  assistantRoot,
  footerRow,
  messageText,
  receiptRow,
  srOnly,
} from './message.css';

export { messageFromItem, normalizeMessage } from '@session-chat/state/message-presentation';

/** 主人的回答一行:高度是常量,不换行(长了截断)。 */
const RECEIPT_H = 24;

// ── Measure ───────────────────────────────────────────────────────────────────

function usesUserMessageMeasurement(item: ChatMessage): boolean {
  return Boolean(item.role === 'user' || item.sentMessages?.length || item.sentAttachment || item.sentAttachments || item.ownerNotification?.files?.length);
}

export function measureMessage(item: ChatMessage, ctx: MeasureCtx, baseVars: MessageVars): number {
  // How a password_run ended is drawn as that request's card, in either layout.
  const run = passwordRunResult(item);
  // Its command is shown until folded: the row's toggle is what folds it.
  if (run) return passwordCardHeight(run.request, ctx.width, rowTranslator(ctx), !ctx.expanded(item.id));
  if (ctx.theme.layout.agentConversation && isBranchNotice(item)) return branchNoticeHeight(item, ctx);
  const scheduled = ctx.theme.layout.agentConversation ? scheduledPromptParts(item) : [];
  if (scheduled.length) return scheduled.reduce((height, part) => height + (isScheduledPrompt(part)
    ? scheduledPromptHeight([part], ctx) : measureMessage(part, ctx, baseVars)), 0);
  if (isConversationMessage(item, ctx)) return conversationMessageHeight(item, ctx, baseVars);
  if (messageReceipt(item)) return RECEIPT_H;
  const vars = effectiveMessageVars(baseVars, ctx.theme.layout);

  // Delivered inputs share the user-message body, plus a compact source line.
  if (item.role === 'user' && item.guguDelivery) {
    return measureDelivery(item, ctx, DELIVERY_VARS, baseVars);
  }

  // hook 说的话不是 agent 的回复，是一块框（#4981）。
  // (子智能体跑完的通知已经不走消息这条路了 —— 它是一行工具调用，见 item-fold 的
  //  `subagent_done` 分支。)
  if (item.hookNotice) {
    return measureHookNotice(item, ctx, HOOK_NOTICE_VARS, { label: rowTranslator(ctx)('transcript.hookNoticeFrom', { hook: item.hookNotice.hookName }) });
  }

  if (usesUserMessageMeasurement(item)) return measureUserMessage(item, ctx, baseVars);

  // assistant / thought
  const blocks = messageBlocks(item, ctx.caches);
  const footer = (isFinalReply(item, ctx) ? vars.footerH : 0) + inputSendStatusHeight(item);
  if (blocks.length === 0) {
    return ctx.theme.fonts.body.lineHeight + footer;
  }
  const stack = layoutBlockStack(blocks, ctx, { isCollapsed: ctx.isCollapsed });
  return stack.height + footer;
}

/**
 * 页脚(复制按钮那一行)只给**跑完后的最后一条回复**(#4981)。
 *
 * 曾经每条助手消息都留 24px 页脚、settled 了就画复制按钮 —— 会话还在跑时,每一段都只是
 * 临时片段,读者看到的是段落之间一块块空白和半截话底下的「复制消息」(owner 2026-09-06:
 * 「这只是个临时片段,而不是最终消息啊」)。谁是最终回复由 ChatRoot 判(会话空闲 + 最后
 * 一条助手消息),这里只比对 id。
 */
function isFinalReply(item: ChatMessage, ctx: Pick<MeasureCtx, 'finalReplyId'>): boolean {
  return item.role === 'assistant' && ctx.finalReplyId != null && ctx.finalReplyId === item.id;
}

function AssistantRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const mCtx = () => props.ctx.measureCtx?.();

  const parsed = createMemo(() => {
    const ctx = mCtx();
    if (!ctx) return [] as Block[];
    return messageBlocks(props.data, ctx.caches);
  });

  const streaming = () => props.data.streaming === true;

  const stack = createMemo<Measured<StackLayout> | null>(() => {
    const ctx = mCtx();
    if (!ctx) return null;
    const blocks = parsed();
    if (blocks.length === 0) return null;
    return layoutBlockStack(blocks, ctx, { isCollapsed: ctx.isCollapsed });
  });

  const totalH = createMemo(() => {
    const ctx = mCtx();
    if (!ctx) return 0;
    return measureMessage(props.data, ctx, props.vars);
  });

  const showFooter = createMemo(() => {
    const ctx = mCtx();
    return ctx ? isFinalReply(props.data, ctx) : false;
  });

  const plainText = () => mCtx() ? blocksPlainText(parsed()) : props.data.text;

  const role = () =>
    (props.data.role === 'thought' ? 'thought' : 'assistant') as 'thought' | 'assistant';

  return (
    <div
      class={`${assistantOuter} ${messageText({ role: role() })} ${assistantRoot}`}
      style={{ height: `${totalH()}px` }}
    >
      <div class={srOnly} role="note" aria-label={plainText()} />
      <StreamContext.Provider value={props.data.streaming ? streaming : null}>
        <Show when={stack()}>{(s) => <BlockStackView node={s()} />}</Show>
      </StreamContext.Provider>
      <Show when={props.data.publicationFailed}><InputSendStatus item={props.data} right={0} top={0} /></Show>
      <Show when={showFooter()}>
        <div class={footerRow} style={{ height: `${props.vars.footerH}px` }}>
          <CopyButton text={props.data.text} />
        </div>
      </Show>
    </div>
  );
}

// ── MessageUnitRender ─────────────────────────────────────────────────────────

/**
 * User-role dispatch shared by the virtualized row and the pinned overlay:
 * delivered and typed inputs share UserMessageCard; deliveries add their source metadata.
 */
function UserMessageRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  return (
    <Show
      when={props.data.guguDelivery}
      fallback={<UserMessageCard data={props.data} ctx={props.ctx} vars={props.vars} />}
    >
      <DeliveryCard data={props.data} ctx={props.ctx} vars={DELIVERY_VARS} messageVars={props.vars} />
    </Show>
  );
}

function MessageUnitRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const data = createMemo(() => presentedMessage(props.data));
  return <MessageContent {...props} data={data()} />;
}

function MessageContent(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  return <Show when={passwordRunResult(props.data)} fallback={<SaidMessage {...props} />}>
    {run => <PasswordRunCard request={run().request} result={run()} toggle={{ id: props.data.id, open: !props.ctx.viewState.isCollapsed(props.data.id) }} />}
  </Show>;
}

function SaidMessage(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const deliveryParts = createMemo(() => scheduledPromptParts(props.data));
  const scheduled = () => props.ctx.measureCtx?.().theme.layout.agentConversation ? deliveryParts() : [];
  return (
    <Show when={scheduled().length} fallback={
    <Show when={props.ctx.measureCtx && isConversationMessage(props.data, props.ctx.measureCtx())}
      fallback={<LegacyMessageUnitRender {...props} />}>
      <ConversationMessage {...props} />
    </Show>
    }><For each={scheduled()}>{part => <Show when={!isBranchNotice(part)} fallback={<BranchNotice data={part} ctx={props.ctx} />}>
      <Show when={isScheduledPrompt(part)} fallback={<MessageContent {...props} data={part} />}>
        <ScheduledPrompt data={part} anchorId={props.data.id} ctx={props.ctx} />
      </Show>
    </Show>}</For></Show>
  );
}

function LegacyMessageUnitRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const translate = useChatTranslator();
  return (
    <Show when={messageReceipt(props.data)} fallback={<MessageBodyRender data={props.data} ctx={props.ctx} vars={props.vars} />}>
      {(reading) => (
        <div class={receiptRow} data-slot={reading().kind} style={{ height: `${RECEIPT_H}px` }}>
          {receiptText(reading(), translate)}
        </div>
      )}
    </Show>
  );
}

function MessageBodyRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const translate = useChatTranslator();
  return (
    <Show
      when={props.data.hookNotice}
      fallback={
        <Show
          when={props.data.role === 'user'}
          fallback={<Show when={props.data.sentMessages?.length || props.data.sentAttachment || props.data.sentAttachments || props.data.ownerNotification?.files?.length} fallback={<AssistantRender data={props.data} ctx={props.ctx} vars={props.vars} />}><UserMessageCard {...props} conversation /></Show>}
        >
          <UserMessageRender data={props.data} ctx={props.ctx} vars={props.vars} />
        </Show>
      }
    >
      {(notice) => (
        // 与上面同一个理由：分派必须是响应式的，`Show` 而不是一次性的 `if`。
        <HookNoticeCard
          data={props.data}
          ctx={props.ctx}
          vars={HOOK_NOTICE_VARS}
          tone={notice().level}
          label={translate('transcript.hookNoticeFrom', { hook: notice().hookName })}
          srLabel={translate(`transcript.hookNoticeLevel.${notice().level}`)}
        />
      )}
    </Show>
  );
}

// ── UnitDef ───────────────────────────────────────────────────────────────────

export const messageUnitDef = defineUnit<ChatMessage, MessageVars>({
  kind: 'message',
  margin: { top: 8, bottom: 8 },
  vars: {
    cardBorder: 1,
    collapsedMaxH: 120,
    expandedMaxH: 360,
    userCardPadX: 16,
    userCardPadY: 16,
    attachGap: 8,
    footerH: 24,
  },

  prepare(item, caches) {
    if (!item.streaming || item.hookNotice || item.guguDelivery || item.conversationNarration
      || item.conversationPart === 'head' || item.sentMessages?.length) return item;
    return { ...item, liveBlocks: messageBlocks(item, caches) };
  },

  estimate(raw, ctx, baseVars): number {
    const item = presentedMessage(raw);
    if (passwordRunResult(item)) return measureMessage(item, ctx, baseVars);
    const scheduled = ctx.theme.layout.agentConversation ? scheduledPromptParts(item) : [];
    if (scheduled.length) return measureMessage(item, ctx, baseVars);
    // Every row of a landing page is estimated at once; a measured body lays each html block out in the DOM.
    if (isConversationMessage(item, ctx)) return conversationMessageHeight(item, ctx, baseVars, estimateUserMessage);
    const vars = effectiveMessageVars(baseVars, ctx.theme.layout);
    if (messageReceipt(item)) return RECEIPT_H;
    if (item.role === 'user' && item.guguDelivery) {
      return estimateDelivery(item, ctx, DELIVERY_VARS, baseVars);
    }
    if (item.hookNotice) {
      return estimateHookNotice(item, ctx, HOOK_NOTICE_VARS);
    }
    if (item.role === 'user' || item.sentAttachment || item.sentAttachments || item.ownerNotification?.files?.length) return estimateUserMessage(item, ctx, baseVars);
    const lines = Math.max(1, Math.ceil(item.text.length / 60));
    const footer = (isFinalReply(item, ctx) ? vars.footerH : 0) + inputSendStatusHeight(item);
    return proseLinesHeight(lines, ctx.theme) + footer;
  },

  measure: (item, ctx, vars) => measureMessage(presentedMessage(item), ctx, vars),

  Render: MessageUnitRender,
});
