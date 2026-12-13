import type { TranscriptTurn, TranscriptItem } from '../acp/models/turns/turn';
import { messageSendTargetOf, turnInputs } from './reply-process';
import { sentAttachmentsOf, type SentAttachment } from './sent-attachment';

/** Adjacent successful sends only: a failed call, another destination or any other output breaks the group. */
export function sentFileGroups(turn: TranscriptTurn, inputs = turnInputs(turn)) {
  const groups: { first: TranscriptItem; last: TranscriptItem; attachments: SentAttachment[]; to: ReturnType<typeof messageSendTargetOf> }[] = [];
  const seen = new Set<string>();
  let previous: (typeof groups)[number] | undefined;
  for (const item of inputs.items) {
    const sent = sentAttachmentsOf(item);
    if (!sent.length) { previous = undefined; continue; }
    const attachments = sent.filter(attachment => !seen.has(attachment.messageId));
    if (!attachments.length) continue;
    for (const attachment of attachments) seen.add(attachment.messageId);
    const to = messageSendTargetOf(item, inputs);
    const destination = (target: typeof to) => target && [target.conversationId ?? target.chatId, target.threadRootId, target.whisper];
    if (previous && to && JSON.stringify(destination(previous.to)) === JSON.stringify(destination(to))) {
      previous.attachments.push(...attachments);
      previous.last = item;
    } else {
      previous = { first: item, last: item, attachments, to };
      groups.push(previous);
    }
  }
  return groups;
}
