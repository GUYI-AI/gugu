import { sliceWholeCharacters } from '@gugu/core/shared/unicodeSlice';
import { isDeliveryEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { readHumanToolResult } from '@gugu/core/shared/humanToolResult';
import { readQuestionAnswerDelivery } from './question-answer';
import type { TranscriptMessage, TranscriptTurn } from '../acp/client';
import { messageReferenceId } from '../acp/client';
import { hasNativeMessageText } from './native-read';
import type { PreviewActivity, PreviewActivitySources } from './preview-activity';

export type PersonalConversationPreview = { text: string; at: number } & PreviewActivity;

// @@@no-turn-ownership 🔴 严禁提出、使用「轮的归属」这个概念（owner 12-01）。
// 「这一轮是谁发起的 / 谁的轮」没有可靠来源：群里 @、通知、转发、主人插话都会落进同一轮。拿它来判断
// 未读、红点、预览、提醒，用户就会看到消不掉的标记（#4307 已被 owner 亲手 revert，#4332）。
// 产品规则只能按「消息」本身来定（这条消息是谁发的、看没看过），❌ 按「轮」定。下面已有的按轮分类是历史债，
// ❌ 在它上面再加任何新用途；要改它，只能往删掉的方向改。
/**
 * Typed by the person signed in here, in this session's own page: queued as 'manual' (`_meta.guguOrigin`, which every
 * message carries) and not a delivery. Their own DM words are 'manual' too, but they arrive in an envelope and live in
 * that chat. Decided by the message alone.
 */
export function isOwnerTypedInput(item: TranscriptMessage): boolean {
  return item._meta?.guguOrigin === 'manual' && !isDeliveryEnvelope(item.text);
}

/** Gugu telling the session how a request it put to its person ended (a password card): nobody else's words. */
function isAskOutcome(item: TranscriptMessage): boolean {
  const segments = readDeliveryEnvelope(item.text)?.segments;
  return segments?.length === 1 && segments[0]!.facts?.route === 'system' && segments[0]!.facts.ref === 'ask';
}

/** Each user message opens or closes a personal segment, by `isOwnerTypedInput` or `isAskOutcome`; the replies after it follow it. */
export function personalConversationMessages(turn: TranscriptTurn): TranscriptMessage[] {
  // Records written before `guguOrigin` (gugu#4773): their steered input kept `guguOwnerInput`, the rest went by the turn.
  const legacyPersonal = turn.trigger ? turn.trigger.kind === 'owner' : turn.initiator === 'user';
  let personal = legacyPersonal;
  const selected: TranscriptMessage[] = [];
  for (const item of turn.items) {
    if (item.kind !== 'message') continue;
    if (item.role === 'user') {
      const legacyOwnerInput = item._meta?.guguOwnerInput;
      personal = isAskOutcome(item) || (item._meta?.guguOrigin ? isOwnerTypedInput(item)
        : typeof legacyOwnerInput === 'boolean' ? legacyOwnerInput : legacyPersonal && !isDeliveryEnvelope(item.text));
    }
    if (personal || item.ownerNotification) selected.push(item);
  }
  return selected;
}

export function nativePreviewText(item: TranscriptMessage): string {
  // Attachment instructions can contain private local paths.
  return item.attachments?.length || /\[(?:Folder file|Image attached at local path:|File at local path:)/.test(item.text)
    // Line breaks stay: the list needs them to tell a code fence or a heading from the words.
    ? '' : sliceWholeCharacters(item.text.trim().replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n'), 0, 180);
}

/** Message time is authoritative; reading/replaying a transcript must never make it new. */
export function personalConversationPreview(turn: TranscriptTurn, activitySources?: PreviewActivitySources): PersonalConversationPreview | null {
  let latest: PersonalConversationPreview | null = null;
  const sources = activitySources?.(turn);
  for (const item of personalConversationMessages(turn)) {
    const at = item.at ?? (item.role === 'assistant' ? turn.endedAt : turn.startedAt);
    // What the host tells the agent of a person's answer is not a line of the conversation.
    if (item.role === 'user' && (readHumanToolResult(item.text) || isAskOutcome(item))) continue;
    if (!hasNativeMessageText(item) || at === undefined || !Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) continue;
    // An answer on a question card reaches the agent wrapped for it; the line is what the person answered. This side does
    // not know the reader's language, so it holds their words only: none when they withdrew, asked to discuss first or
    // skipped every question.
    const answered = item.role === 'user' ? readQuestionAnswerDelivery(item.text) : undefined;
    const said = !answered ? item
      : { ...item, text: answered.state === 'answered' ? answered.words.filter(word => word !== null).join(' / ') : '' };
    const text = /@\[[^\]]+\]\(/.test(said.text) ? '' : nativePreviewText(said);
    if (text) latest = { text, at, ...(sources ? { activityVersion: 1 as const, activity: sources.get(messageReferenceId(turn, item.id) ?? item.id) ?? null } : {}) };
  }
  return latest;
}
