/** @jsxImportSource solid-js */
import { attachmentKind } from '@gugu/core/shared/ui/attachmentType';
import { nativePublicationRecordKey } from '@gugu/session-core/acp/native-prompt';
import { fileImageLinks, withoutFileImages } from '@gugu/session-core/acp/inline-file-images';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import { presentedMessage, safeDeliveredBody, type DeliveryMessagePresentation } from '@session-chat/state/delivery-presentation';
import { rowTranslator } from '../readable-label';
import { ConversationMessage, conversationMessageHeight, isConversationMessage } from './ConversationMessage';
import { StreamContext, createStreamAnimation } from '@session-chat/components/contexts/StreamContext';
import { BlockStackView } from '@session-chat/components/primitives/BlockStackView';
import { CopyButton } from '@session-chat/components/primitives/CopyButton';
import { proseLinesHeight } from '@session-chat/components/rows/markdown/html/layout';
import type { StackLayout } from '@session-chat/core/compose';
import type { MeasureCtx, Measured, RenderCtx } from '@session-chat/core/define';
import { layoutBlockStack } from '@session-chat/core/layout/block-stack';
import type { Block } from '@session-chat/core/markdown/document';
import { blockPlainText } from '@session-chat/core/markdown/plain-text';
import type { SegmentCtx } from '@session-chat/core/units';
import { defineUnit } from '@session-chat/core/units';
import { useChatTranslator } from '@session-chat/localization';
import { For, Show, createMemo } from 'solid-js';
import { ScheduledPrompt, isScheduledPrompt, scheduledPromptHeight, scheduledPromptParts } from './ScheduledPrompt';
import type { ChatAttachment, ChatMessage } from '@session-chat/model';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import { sentChatMessage } from '@gugu/session-core/session-record/sent-message';
import { annotationTargetName } from '@gugu/session-core/acp/client';
import { passwordRequest } from './PasswordRequestCard';

/**
 * What an agent handed its owner in the timeline (an owner notification), as chat messages for the host's MessageBody:
 * its words, then each file kept in the session's folder. A file-only note's text is the file's name: not said twice.
 */
function ownerNotificationMessages(item: ChatMessage): MessageItem[] | undefined {
  const note = item.ownerNotification;
  if (!note || passwordRequest(item)) return undefined;
  const files = (note.files ?? []).map((file, index) => sentChatMessage({ id: `${note.requestId}:file:${index}`, chat_id: '', at: item.at,
    content: attachmentEnvelope(file.name, file.sizeBytes, file.mimeType), content_type: 'attachment', session_file: { path: file.path, sha256: file.sha256 } }));
  const text = item.text.trim() && item.text !== note.files?.[0]?.name
    ? [sentChatMessage({ id: note.requestId, chat_id: '', at: item.at, content: item.text, content_type: 'text' })] : [];
  return [...text, ...files];
}
import {
  effectiveMessageVars,
  type MessageVars,
} from './metrics';
import { InputSendStatus, inputSendStatusHeight } from './InputSendStatus';
import { UserMessageCard } from './UserMessageCard';
import { estimateUserMessage, measureUserMessage } from './user-message-metrics';
import { DELIVERY_VARS, DeliveryCard, estimateDelivery, measureDelivery } from './DeliveryCard';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { sessionProtocolText } from '@gugu/core/shared/ui/taskProtocolText';
import { parseHookNotice } from '@session-chat/lib/hook-notice';
import { messageQuestionAnswer } from '@session-chat/state/message-presentation';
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
  questionAnswerRow,
  srOnly,
} from './message.css';

/** 主人的回答一行:高度是常量,不换行(长了截断)。 */
const QUESTION_ANSWER_H = 24;

function messageDeliveryPresentation(
  item: ChatMessage,
  deliveredMessage?: (id: string) => DeliveryMessagePresentation | undefined,
) {
  const originalDelivery = item.guguDelivery ?? readDeliveryEnvelope(item.text);
  const originalAttachments = originalDelivery?.segments.flatMap(segment => deliveredMessage?.(segment.facts?.messageId?.replace(/^msg:/, '') ?? '')?.attachments ?? []);
  const segments = originalDelivery?.segments.map(segment => ({ ...segment, body: sessionProtocolText(deliveredMessage?.(segment.facts?.messageId?.replace(/^msg:/, '') ?? '')?.text ?? safeDeliveredBody(segment.body)) }));
  const guguDelivery = originalDelivery ? {
    ...originalDelivery,
    body: segments!.map(segment => segment.body).join('\n\n'),
    segments: segments!,
  } : null;
  return { guguDelivery, originalAttachments };
}

function attachmentDisplayFields(attachment: ChatAttachment): ChatAttachment {
  return {
    id: attachment.id,
    name: attachment.name,
    ...(attachment.kind ? { kind: attachment.kind } : {}),
    ...(attachment.href ? { href: attachment.href } : {}),
    ...(attachment.dataUrl ? { dataUrl: attachment.dataUrl } : {}),
    ...(attachment.imageDimensions ? { imageDimensions: attachment.imageDimensions } : {}),
  };
}

function messageAttachments(
  item: ChatMessage,
  sentFiles: ChatMessage['sentAttachments'],
  ownerFiles: ChatMessage['attachments'],
  originalAttachments: ChatMessage['attachments'],
): ChatMessage['attachments'] {
  return sentFiles
    ? sentFiles.map(file => ({
      id: file.href.startsWith('gugu-message-file://') ? file.href : `gugu-message-file://${file.messageId}`,
      name: file.name,
      kind: file.kind ?? 'file',
      href: file.href,
    }))
    : (ownerFiles?.length ? ownerFiles : originalAttachments?.length ? originalAttachments : item.attachments)?.map(attachmentDisplayFields);
}

type SentFile = { itemId: string; name: string; image?: true };
type PictureSize = { width: number; height: number };

/** A sent folder file as the strip draws it; a picture at its folder file's pixel size once the host has read it. */
function sentFileAttachment(file: SentFile, readSize?: (itemId: string) => PictureSize | undefined): ChatAttachment {
  const href = `gugu-file://${file.itemId}`;
  const kind = file.image ? 'image' : attachmentKind({ fileName: file.name, mimeType: '' });
  const size = kind === 'image' ? readSize?.(file.itemId) : undefined;
  return { id: href, href, name: file.name, kind, ...(size ? { imageDimensions: size } : {}) };
}

function normalizeUserMessageAttachments(normalized: ChatMessage, folderFileSize?: (itemId: string) => PictureSize | undefined): void {
  // The files a person sent with the words are folder files the words link (`fileLinkLines`): the lines after the words,
  // and each picture placed in them (`![Image 1](gugu-file://<id>…)`), drawn above the words the way a chat draws a
  // picture with its caption (owner 11-26): the words leave their places out. One folder file is drawn once, however
  // often the words link it. The record's own `attachments` are the runtime's pictures, not folder files: a stored
  // record's echoes of the files it sent are taken away where it is read (`upgradeStoredTurnFiles`).
  const linked = readFileLinkLines(normalized.text);
  const sent: SentFile[] = [...fileImageLinks(linked.text).map(link => ({ itemId: link.itemId, name: link.label, image: true as const })), ...linked.files]
    .filter((file, at, all) => all.findIndex(each => each.itemId === file.itemId) === at);
  if (sent.length) normalized.text = withoutFileImages(linked.text, () => true);
  const files = sent.map(file => sentFileAttachment(file, folderFileSize));
  // Each comment sent with the words is a row of its own: what it points at, and the comment.
  const annotations = (normalized.annotations ?? []).map(annotation => ({ id: `annotation:${annotation.number}`, kind: 'annotation' as const,
    name: `${annotation.number} · ${annotationTargetName(annotation.target)}`, title: annotation.target, detail: annotation.comment }));
  if (files.length || annotations.length) normalized.attachments = [...(normalized.attachments ?? []), ...files, ...annotations];
}

export function normalizeMessage(item: ChatMessage, deliveredMessage?: (id: string) => DeliveryMessagePresentation | undefined,
  folderFileSize?: (itemId: string) => PictureSize | undefined): ChatMessage {
  // A message the agent sent to people is drawn by the host's MessageBody (its own text and files go with it).
  const sentMessages = item.sentMessages ?? ownerNotificationMessages(item);
  if (sentMessages?.length) return { ...item, sentMessages, attachments: undefined };
  const sentFiles = item.sentAttachments ?? (item.sentAttachment ? [item.sentAttachment] : undefined);
  const ownerFiles: ChatMessage['attachments'] = item.ownerNotification?.files?.map(file => ({ id: `path:${file.path}`, name: file.name,
    kind: attachmentKind({ fileName: file.name, mimeType: file.mimeType }) }));
  const { guguDelivery, originalAttachments } = messageDeliveryPresentation(item, deliveredMessage);
  // 只有 agent 那一路会带 hook 通知：桥把它当助手消息发过来。用户自己打的字里出现同样的
  // 形状是他引用的原文，❌ 不能拿它当钩子说话。
  const hookNotice =
    item.hookNotice ?? (item.role === 'assistant' ? (parseHookNotice(item.text) ?? undefined) : undefined);
  const questionAnswer = messageQuestionAnswer(item);
  if (questionAnswer) return { ...item, questionAnswer };
  const normalized: ChatMessage = {
    ...item,
    ...(guguDelivery ? { text: guguDelivery.body, guguDelivery } : {}),
    ...(hookNotice ? { text: hookNotice.body, hookNotice } : {}),
    ...(sentFiles ? { text: sentFiles.flatMap(file => file.caption ? [file.caption] : []).join('\n\n') } : {}),
    ...(ownerFiles?.length ? { text: '' } : {}),
    attachments: messageAttachments(item, sentFiles, ownerFiles, originalAttachments),
  };
  // 用户消息上的附件条只画结构化附件(上传的、发出的文件)。正文里的 `@[name](path)` 是引用,
  // 不论路径是不是绝对的,都留在正文里画成胶囊 —— 引用不是「我附了它」。
  if (normalized.role === 'user') normalizeUserMessageAttachments(normalized, folderFileSize);
  return normalized;
}

export function messageFromItem(item: ChatMessage, ctx: SegmentCtx): ChatMessage {
  const failures = ctx.nativePublicationFailures;
  const recordKey = failures?.size ? nativePublicationRecordKey(item) : undefined;
  const normalized = normalizeMessage(item, undefined, ctx.folderFileSize);
  const read = (ctx.rowPresentation ?? ctx).deliveredMessage;
  if (read && normalized.guguDelivery) {
    const ids = normalized.guguDelivery.segments.flatMap(segment => segment.facts?.messageId ? [segment.facts.messageId.replace(/^msg:/, '')] : []);
    if (ids.length) normalized.readDeliveryContent = () => {
      if (!ids.some(id => read(id))) return undefined;
      const { text, attachments, guguDelivery } = normalizeMessage(item, read, (ctx.rowPresentation ?? ctx).folderFileSize);
      return { text, attachments, guguDelivery };
    };
  }
  return {
    ...normalized,
    // A warm handover keeps the row ID; a reopened record knows the provider's message ID.
    publicationFailed: !!failures && (failures.has(String(item._meta?.guguPublicationId ?? item._meta?.guguClientMessageId ?? item.id))
      || (recordKey !== undefined && failures.has(recordKey))),
    streaming: ctx.active && item.role === 'assistant' && !item.ownerNotification,
  };
}

// ── Measure ───────────────────────────────────────────────────────────────────

function usesUserMessageMeasurement(item: ChatMessage): boolean {
  return Boolean(item.role === 'user' || item.sentMessages?.length || item.sentAttachment || item.sentAttachments || item.ownerNotification?.files?.length);
}

export function measureMessage(item: ChatMessage, ctx: MeasureCtx, baseVars: MessageVars): number {
  const scheduled = ctx.theme.layout.agentConversation ? scheduledPromptParts(item) : [];
  if (scheduled.length) return scheduled.reduce((height, part) => height + (isScheduledPrompt(part)
    ? scheduledPromptHeight([part], ctx) : measureMessage(part, ctx, baseVars)), 0);
  if (isConversationMessage(item, ctx)) return conversationMessageHeight(item, ctx, baseVars);
  if (messageQuestionAnswer(item)) return QUESTION_ANSWER_H;
  const vars = effectiveMessageVars(baseVars, ctx.theme.layout);
  const blocks = item.streaming
    ? ctx.caches.parseBlocksStreaming(item.id, item.text)
    : ctx.caches.parseBlocks(item.id, item.text);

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

  // One frontier Map per mounted instance — persists across streaming chunks
  // because the <For> in UnitRow keeps this component alive. Shared by ref with
  // StreamContext so an html block can update it after each paint without reactivity.
  const parsed = createMemo(() => {
    const ctx = mCtx();
    if (!ctx) return [] as Block[];
    return props.data.streaming
      ? ctx.caches.parseBlocksStreaming(props.data.id, props.data.text)
      : ctx.caches.parseBlocks(props.data.id, props.data.text);
  });

  const streamAnimation = createStreamAnimation(() => props.data.text, () => props.data.streaming === true);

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

  const plainText = () => {
    const ctx = mCtx();
    if (!ctx) return props.data.text;
    // Use the same parse path as the renderer so we don't trigger a full reparse
    // during streaming just for the screen-reader text.
    const parse = props.data.streaming ? ctx.caches.parseBlocksStreaming : ctx.caches.parseBlocks;
    return parse(props.data.id, props.data.text).map(blockPlainText).join('\n\n');
  };

  const role = () =>
    (props.data.role === 'thought' ? 'thought' : 'assistant') as 'thought' | 'assistant';

  return (
    <div
      class={`${assistantOuter} ${messageText({ role: role() })} ${assistantRoot}`}
      style={{ height: `${totalH()}px` }}
    >
      <div class={srOnly} role="note" aria-label={plainText()} />
      <StreamContext.Provider value={props.data.streaming ? streamAnimation : null}>
        <Show when={stack()}>{(s) => <BlockStackView node={s()} />}</Show>
      </StreamContext.Provider>
      <Show when={props.data.publicationFailed}><InputSendStatus item={props.data} right={0} top={0} /></Show>
      <Show when={showFooter()}>
        <div class={footerRow} style={{ height: `${props.vars.footerH}px` }}>
          <CopyButton text={props.data.text} variant="inline" />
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
  const deliveryParts = createMemo(() => scheduledPromptParts(props.data));
  const scheduled = () => props.ctx.measureCtx?.().theme.layout.agentConversation ? deliveryParts() : [];
  return (
    <Show when={scheduled().length} fallback={
    <Show when={props.ctx.measureCtx && isConversationMessage(props.data, props.ctx.measureCtx())}
      fallback={<LegacyMessageUnitRender {...props} />}>
      <ConversationMessage {...props} />
    </Show>
    }><For each={scheduled()}>{part => <Show when={isScheduledPrompt(part)} fallback={<MessageContent {...props} data={part} />}>
      <ScheduledPrompt data={part} anchorId={props.data.id} ctx={props.ctx} />
    </Show>}</For></Show>
  );
}

function LegacyMessageUnitRender(props: { data: ChatMessage; ctx: RenderCtx; vars: MessageVars }) {
  const translate = useChatTranslator();
  return (
    <Show when={messageQuestionAnswer(props.data)} fallback={<MessageBodyRender data={props.data} ctx={props.ctx} vars={props.vars} />}>
      {(reading) => (
        <div class={questionAnswerRow} data-slot="question-answer" style={{ height: `${QUESTION_ANSWER_H}px` }}>
          {reading().answer === null
            ? translate('transcript.questionWithdrawn')
            : translate('transcript.questionAnswered', { answer: reading().answer ?? '' })}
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

  estimate(raw, ctx, baseVars): number {
    const item = presentedMessage(raw);
    const scheduled = ctx.theme.layout.agentConversation ? scheduledPromptParts(item) : [];
    if (scheduled.length) return measureMessage(item, ctx, baseVars);
    // Every row of a landing page is estimated at once; a measured body lays each html block out in the DOM.
    if (isConversationMessage(item, ctx)) return conversationMessageHeight(item, ctx, baseVars, estimateUserMessage);
    const vars = effectiveMessageVars(baseVars, ctx.theme.layout);
    if (messageQuestionAnswer(item)) return QUESTION_ANSWER_H;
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
