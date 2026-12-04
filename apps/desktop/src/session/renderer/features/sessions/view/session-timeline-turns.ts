import { activityPreviewLabel, activityPreviewSources } from '@gugu/session-chat-ui/activity-preview';
import { messageReferenceId } from '@gugu/session-core/acp/client';
import { isAppRoute, readDeliveryEnvelope, type DeliveryReadFacts } from '@gugu/core/local/agent/deliveryEnvelope';
import { timelineRailAdmits, timelineRailMessages, timelineRailPreviewText, type TimelineRailOptions } from '@gugu/core/shared/timelineRail';
import { shownSender, type SelfIdentity, type TranscriptTurn } from '@gugu/session-chat-ui';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import type { SessionOutlineTurn } from '@shared/core/sessions/session-outline';
import { freezeInDev } from '@/lib/freeze-in-dev';

/** Sender shown on a delivered turn's tick and preview. */
// #4874 Owner 2026-09-04 asked to show who sent a delivered turn. Identical rail ticks had hidden its source; distinguish it and name the sender.
export type TimelineSender =
  | { kind: 'chat'; name: string }
  /** `chatId` 从来源链接里取(信封的 chat 是群号,给 agent 寻址用);名字由画的那一层按它去认。 */
  | { kind: 'group'; name: string; chatId: string | null }
  | { kind: 'session'; name: string }
  /** #6387 An installed extension, relaying what the person did in it. */
  | { kind: 'extension'; name: string }
  /** 咕咕 itself (a `system` notice), or a legacy / batched envelope that names nobody. */
  | { kind: 'gugu' };

/**
 * One navigable input and the first reply before the next input. Never changed once made (frozen in development): the
 * rail redraws a tick only for a new turn object, so new content must come as a new turn.
 */
export interface TimelineTurn {
  id: string;
  /** Additional inputs can share a provider turn with the first input. */
  sourceTurnId?: string;
  /** Item to scroll to on click — the turn's first item, i.e. the prompt. */
  anchorItemId: string;
  /** Every item id of the turn: the rail maps the row under the reading line back to its turn by these. */
  itemIds: string[];
  prompt: string;
  reply: string;
  /** Absent for the user's own turns. */
  sender?: TimelineSender;
  /** Set while the turn is not loaded: the message's durable reference, which a jump asks the transcript to reveal. */
  reference?: string;
  /** The provider turn's 0-based place in the whole conversation; a paged rail numbers its ticks by it. */
  seq?: number;
}

/** What the machine that keeps the conversation says about one turn this window has not loaded (`getOutlinePage`). */
export type TimelineOutlineTurn = SessionOutlineTurn;

function senderOf(facts: DeliveryReadFacts, self: SelfIdentity | null): TimelineSender {
  // #5048 the signed-in user's own delivered turn is named from the local profile, like the card.
  const name = shownSender(facts.from, facts.fromId, self);
  if (!name) return { kind: 'gugu' };
  if (facts.route === 'session-direct') return { kind: 'session', name };
  if (isAppRoute(facts.route)) return { kind: 'extension', name };
  if (facts.chatKind === 'group') return { kind: 'group', name, chatId: (facts.sourceLink && parseConversationLink(facts.sourceLink)?.chatId) || null };
  return { kind: 'chat', name };
}

function timelineEntry(
  turnId: string, seq: number | undefined, itemId: string, index: number, first: boolean, prompt: string, sender?: TimelineSender,
): TimelineTurn {
  const isFirst = first && index === 0;
  return {
    id: isFirst ? turnId : `${turnId}:${itemId}${index ? `:${index}` : ''}`,
    ...(isFirst ? {} : { sourceTurnId: turnId }),
    anchorItemId: itemId, itemIds: [itemId], prompt, reply: '',
    ...(sender ? { sender } : {}),
    ...(seq === undefined ? {} : { seq }),
  };
}

function appendTimelineInputs(
  turn: TranscriptTurn, item: { id: string; text: string }, firstInput: boolean,
  self: SelfIdentity | null, options: TimelineRailOptions, turns: TimelineTurn[],
): TimelineTurn | undefined {
  const delivery = readDeliveryEnvelope(item.text);
  if (turn.initiator !== 'user' && !delivery) return undefined;
  const humans = timelineRailMessages(item.text, { ...options, selfUserId: self?.userId ?? options.selfUserId });
  let current: TimelineTurn | undefined;
  for (const [index, human] of humans.entries()) {
    current = timelineEntry(turn.id, turn.seq, item.id, index, firstInput, human.text, human.sender ? senderOf(human.sender, self) : undefined);
    turns.push(current);
  }
  // A reply to a mixed batch cannot be attributed to any one human.
  return delivery && delivery.segments.length !== humans.length ? undefined : current;
}

/**
 * Provider turns can contain several user inputs (steer / chat deliveries).
 * Each input owns only the items up to the next input, so preview, reading
 * marker and jump all refer to the same message. Callers supply both history
 * and the active snapshot; completion is not a prerequisite for navigation.
 */
export function timelineTurnsFromTranscript(
  transcript: readonly TranscriptTurn[],
  self: SelfIdentity | null = null,
  options: TimelineRailOptions = {},
  activityContext?: Parameters<typeof activityPreviewLabel>[1],
): TimelineTurn[] {
  const turns: TimelineTurn[] = [];
  for (const turn of transcript) {
    const activitySources = activityContext ? activityPreviewSources(turn) : null;
    let current: TimelineTurn | undefined;
    let first = true;
    for (const item of turn.items) {
      if (item.kind === 'message' && item.role === 'user') {
        // Every input ends the preceding preview, including a hidden delivery.
        current = appendTimelineInputs(turn, item, first, self, options, turns);
        first = false;
        continue;
      }
      if (!current) continue;
      current.itemIds.push(item.id);
      if (!current.reply && item.kind === 'message' && item.role === 'assistant') {
        const folded = activitySources && activityPreviewLabel(activitySources.get(messageReferenceId(turn, item.id) ?? item.id), activityContext!) !== null;
        if (!folded) current.reply = timelineRailPreviewText(item.text);
      }
    }
  }
  return freezeInDev(turns);
}

/**
 * The same entries for turns that are not loaded, from their outline. The machine listed every input some reader
 * could show; this reader's directory decides, as it does for loaded turns, and the ids are the ones the entries
 * will have once their turns load.
 */
export function timelineTurnsFromOutline(
  outline: readonly TimelineOutlineTurn[],
  self: SelfIdentity | null = null,
  options: TimelineRailOptions = {},
): TimelineTurn[] {
  const admit = { ...options, selfUserId: self?.userId ?? options.selfUserId };
  const turns: TimelineTurn[] = [];
  for (const turn of outline) for (const input of turn.inputs) {
    const humans = input.candidates.filter((candidate) => timelineRailAdmits({ sender: candidate.sender as DeliveryReadFacts | null }, admit));
    // A reply to a mixed batch cannot be attributed to any one human.
    const attributed = input.segments === null || input.segments === humans.length;
    for (const [index, human] of humans.entries()) {
      const sender = human.sender ? senderOf(human.sender as DeliveryReadFacts, self) : undefined;
      turns.push({
        ...timelineEntry(turn.id, turn.seq, input.itemId, index, input.first, human.text, sender),
        reply: attributed && index === humans.length - 1 ? input.reply : '',
        reference: input.reference,
      });
    }
  }
  return freezeInDev(turns);
}

/**
 * 画在轨道上的一格。轮数超过轨道站得下的格数时一格代表多轮(见 `turnsPerTick`),
 * 于是「一格 = 一轮」不再恒成立,`from`/`to` 说清它到底代表哪几轮(1 基,闭区间)。
 */
interface TimelineTick {
  /** 代表这一格的那一轮:格子里有投递就取第一条投递,否则取头一轮。 */
  turn: TimelineTurn;
  from: number;
  to: number;
  /**
   * 这一格里有没有别人发来的。tone 认它而不是 `turn.sender` —— 否则一条投递被埋在
   * 格子中间就整格看不出来,而「要看出来消息来自于谁」是 owner 2026-09-04 定的。
   * 取第一条投递当代表,正是为了让 tone 与预览卡上的名字对得上。
   */
  delivered: boolean;
}

/** 按「一格 n 轮」把轮次切成格子:每一轮都归属某一格,❌ 没有一轮被丢在格子之外。 */
export function ticksFromTurns(
  turns: readonly TimelineTurn[],
  turnsPerTick: number,
  /**
   * A rail that holds one page of a long conversation numbers a tick by its turns' places in the whole conversation, and
   * never lets one tick span the page and the loaded end below it (they need not be adjacent).
   */
  paged = false,
): TimelineTick[] {
  const stride = Math.max(1, Math.floor(turnsPerTick));
  const ticks: TimelineTick[] = [];
  for (let start = 0; start < turns.length;) {
    let end = Math.min(turns.length, start + stride);
    if (paged) {
      const boundary = turns.findIndex((turn, at) => at > start && at < end && !turn.reference !== !turns[start]!.reference);
      if (boundary !== -1) end = boundary;
    }
    const group = turns.slice(start, end);
    const delivered = group.find((turn) => turn.sender !== undefined);
    const places = paged ? group.flatMap((turn) => turn.seq === undefined ? [] : [turn.seq + 1]) : [];
    ticks.push({
      turn: delivered ?? group[0],
      from: places.length ? Math.min(...places) : start + 1,
      to: places.length ? Math.max(...places) : end,
      delivered: delivered !== undefined,
    });
    start = end;
  }
  return ticks;
}
