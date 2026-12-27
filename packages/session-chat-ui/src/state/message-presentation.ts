import { readHumanToolResult } from '@gugu/core/shared/humanToolResult';
import { attachmentKind } from '@gugu/core/shared/ui/attachmentType';
import { nativePublicationRecordKey } from '@gugu/session-core/acp/native-prompt';
import { fileImageLinks, withoutFileImages } from '@gugu/session-core/acp/inline-file-images';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import type { ParseCaches } from '@session-chat/core/caches';
import type { SegmentCtx } from '@session-chat/core/units';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import { sentChatMessage } from '@gugu/session-core/session-record/sent-message';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { sessionProtocolText } from '@gugu/core/shared/ui/taskProtocolText';
import { parseHookNotice } from '@session-chat/lib/hook-notice';
import { PASSWORD_REQUEST_PREFIX, passwordRunResultOf, type PasswordRequestView, type PasswordRunResult } from '@gugu/core/shared/passwordBetaProtocol';
import { safeDeliveredBody, type DeliveryMessagePresentation } from './delivery-presentation';
import { questionAnswerText, readQuestionAnswerDelivery } from '@gugu/session-core/session-record/question-answer';
import type { ChatAttachment, ChatMessage } from '@session-chat/model';
import type { ChatTranslator } from '@session-chat/localization';

export function messageBlocks(item: ChatMessage, caches: Pick<ParseCaches, 'parseBlocks' | 'parseBlocksStreaming'>) {
  if (!item.streaming) return caches.parseBlocks(item.id, item.text);
  return item.liveBlocks ?? caches.parseBlocksStreaming(item.id, item.text);
}

type Receipt = NonNullable<ChatMessage['receipt']>;

/** Match the whole host delivery, never a tag quoted in prose, an example, or an assistant response. */
function toolReceipt(text: string): Receipt | undefined {
  const payload = readHumanToolResult(text);
  if (!payload) return undefined;
  const result = payload.result;
  const kind = 'human-tool-result';
  if (payload.tool !== 'app_install' || typeof result?.name !== 'string' || !result.name.trim()) {
    return { kind, key: 'transcript.appResultReceived' };
  }
  const values = { name: result.name };
  if (result.installed === true) return { kind, key: 'transcript.appInstalled', values };
  if (result.outcome === 'declined') return { kind, key: 'transcript.appInstallDeclined', values };
  if (result.outcome === 'timeout') return { kind, key: 'transcript.appInstallExpired', values };
  return { kind, key: 'transcript.appNotInstalled', values };
}

/** Raw activity boundaries, measurement and rendering all use the same status decision. */
export function messageReceipt(item: ChatMessage): Receipt | undefined {
  if (item.receipt) return item.receipt;
  if (item.role !== 'user') return undefined;
  const reading = readQuestionAnswerDelivery(item.text);
  if (!reading) return toolReceipt(item.text);
  const kind = 'question-answer';
  if (reading.state === 'withdrawn') return { kind, key: 'transcript.questionWithdrawn' };
  if (reading.state === 'discuss') return { kind, key: 'transcript.questionDiscussed' };
  return { kind, key: 'transcript.questionAnswered', answers: reading.words };
}

/** The receipt's one line in the reader's language, the word for a skipped question included. */
export function receiptText({ key, values, answers }: Receipt, translate: ChatTranslator): string {
  return translate(key, answers ? { answer: questionAnswerText(answers, translate('transcript.questionSkipped')) } : values);
}

export function passwordRequest(item: ChatMessage): PasswordRequestView | null {
  if (!item.ownerNotification || !item.text.startsWith(PASSWORD_REQUEST_PREFIX)) return null;
  try {
    const value = JSON.parse(item.text.slice(PASSWORD_REQUEST_PREFIX.length)) as PasswordRequestView;
    return value.requestId === item.ownerNotification.requestId && typeof value.origin === 'string'
      && typeof value.sessionId === 'string' && typeof value.agent === 'string' ? value : null;
  } catch { return null; }
}

/** The delivery that ended a password_run: drawn as the request's card with how it ended, not as its words. */
export function passwordRunResult(item: ChatMessage): PasswordRunResult | null {
  if (item.role !== 'user') return null;
  const delivery = item.guguDelivery ?? readDeliveryEnvelope(item.text);
  const segment = delivery?.segments.length === 1 ? delivery.segments[0] : undefined;
  return segment?.facts?.route === 'system' && segment.facts.fromId === 'system:gugu' ? passwordRunResultOf(segment.body) : null;
}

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
  const receivedMessages = originalDelivery?.segments.flatMap(segment => {
    const message = deliveredMessage?.(segment.facts?.messageId?.replace(/^msg:/, '') ?? '')?.message;
    return message ? [message] : [];
  });
  return { guguDelivery, originalAttachments, receivedMessages };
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
  if (files.length) normalized.attachments = [...(normalized.attachments ?? []), ...files];
}

export function normalizeMessage(item: ChatMessage, deliveredMessage?: (id: string) => DeliveryMessagePresentation | undefined,
  folderFileSize?: (itemId: string) => PictureSize | undefined): ChatMessage {
  // A message the agent sent to people is drawn by the host's MessageBody (its own text and files go with it).
  const sentMessages = item.sentMessages ?? ownerNotificationMessages(item);
  if (sentMessages?.length) return { ...item, sentMessages, attachments: undefined };
  const sentFiles = item.sentAttachments ?? (item.sentAttachment ? [item.sentAttachment] : undefined);
  const ownerFiles: ChatMessage['attachments'] = item.ownerNotification?.files?.map(file => ({ id: `path:${file.path}`, name: file.name,
    kind: attachmentKind({ fileName: file.name, mimeType: file.mimeType }) }));
  const { guguDelivery, originalAttachments, receivedMessages } = messageDeliveryPresentation(item, deliveredMessage);
  // 只有 agent 那一路会带 hook 通知：桥把它当助手消息发过来。用户自己打的字里出现同样的
  // 形状是他引用的原文，❌ 不能拿它当钩子说话。
  const hookNotice =
    item.hookNotice ?? (item.role === 'assistant' ? (parseHookNotice(item.text) ?? undefined) : undefined);
  const receipt = messageReceipt(item);
  if (receipt) return { ...item, receipt };
  const normalized: ChatMessage = {
    ...item,
    ...(receivedMessages?.length ? { receivedMessages } : {}),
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
      const { text, attachments, guguDelivery, receivedMessages } = normalizeMessage(item, read, (ctx.rowPresentation ?? ctx).folderFileSize);
      return { text, attachments, guguDelivery, receivedMessages };
    };
  }
  // A settled group cannot translate during projection. Resolve the label when the row is read.
  if (item.role === 'user' && item._meta?.guguVoiceDelegation === true) {
    const content = normalized.readDeliveryContent;
    const presentation = ctx.rowPresentation ?? ctx;
    normalized.readDeliveryContent = () => {
      const current = content?.();
      return { ...current, text: `${presentation.translate('transcript.voiceDelegation')}\n${current?.text ?? normalized.text}` };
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
