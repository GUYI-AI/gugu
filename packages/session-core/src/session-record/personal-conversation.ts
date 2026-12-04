import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptMessage, TranscriptTurn } from '../acp/client';
import { messageReferenceId } from '../acp/client';
import type { PreviewActivity, PreviewActivitySources } from './preview-activity';

export type PersonalConversationPreview = { text: string; at: number } & PreviewActivity;

// @@@no-turn-ownership 🔴 严禁提出、使用「轮的归属」这个概念（owner 12-01）。
// 「这一轮是谁发起的 / 谁的轮」没有可靠来源：群里 @、通知、转发、主人插话都会落进同一轮。拿它来判断
// 未读、红点、预览、提醒，用户就会看到消不掉的标记（#4307 已被 owner 亲手 revert，#4332）。
// 产品规则只能按「消息」本身来定（这条消息是谁发的、看没看过），❌ 按「轮」定。下面已有的按轮分类是历史债，
// ❌ 在它上面再加任何新用途；要改它，只能往删掉的方向改。
/** Owner steering can open a personal segment inside a delivery-started turn. */
export function personalConversationMessages(turn: TranscriptTurn): TranscriptMessage[] {
  const legacyPersonal = turn.trigger ? turn.trigger.kind === 'owner' : turn.initiator === 'user';
  let personal = legacyPersonal;
  const selected: TranscriptMessage[] = [];
  for (const item of turn.items) {
    if (item.kind !== 'message') continue;
    if (item.role === 'user') {
      const ownerInput = item._meta?.guguOwnerInput;
      personal = typeof ownerInput === 'boolean' ? ownerInput : legacyPersonal && !isDeliveryEnvelope(item.text);
    }
    if (personal || item.ownerNotification) selected.push(item);
  }
  return selected;
}

/** Message time is authoritative; reading/replaying a transcript must never make it new. */
export function personalConversationPreview(turn: TranscriptTurn, activitySources?: PreviewActivitySources): PersonalConversationPreview | null {
  let latest: PersonalConversationPreview | null = null;
  const sources = activitySources?.(turn);
  for (const item of personalConversationMessages(turn)) {
    const at = item.at ?? (item.role === 'assistant' ? turn.endedAt : turn.startedAt);
    if (!item.text.trim() || item.text.trim() === '[NO_REPLY]' || at === undefined || !Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) continue;
    // Attachment instructions can contain private local paths.
    const text = item.attachments?.length || /\[(?:Folder file|Image attached at local path:|File at local path:)/.test(item.text) || /@\[[^\]]+\]\(/.test(item.text)
      ? '' : item.text.trim().replace(/\s+/g, ' ').slice(0, 180);
    if (text) latest = { text, at, ...(sources ? { activityVersion: 1 as const, activity: sources.get(messageReferenceId(turn, item.id) ?? item.id) ?? null } : {}) };
  }
  return latest;
}
