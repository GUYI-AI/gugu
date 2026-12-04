import { readDeliveryEnvelope, type DeliveryReadFacts } from '@gugu/core/local/agent/deliveryEnvelope';
import { timelineRailCandidates, timelineRailPreviewText } from '@gugu/core/shared/timelineRail';
import type { DisplayOutlineEntry, DisplayOutlineInput } from '@gugu/session-core/session-record/display-contract';
import { messageReferenceId, type TranscriptTurn } from '@gugu/session-core/acp/client';
import { HOST_PROMPT_HASH } from '@gugu/session-core/acp/native-prompt';

/**
 * @@@outline-of-the-whole-conversation — what a timeline rail needs to draw the turns its window has not loaded:
 * who asked what, and how the reply began. A window loads history a page at a time from the newest end; without
 * this its rail ends where the loaded pages end, and a conversation of thousands of turns shows as its last few
 * dozen. The machine that keeps the conversation reads the outline off its timeline without sending the turns: a few
 * hundred bytes per input.
 *
 * It lists candidates (`timelineRailCandidates`): the reader's own identity directory decides which of them its rail
 * shows, exactly as it does for loaded turns.
 */
type SessionOutlineSender = Pick<DeliveryReadFacts, 'route' | 'from' | 'fromId' | 'fromType' | 'chatKind' | 'sourceLink'>;
export type SessionOutlineInput = DisplayOutlineInput;
/** `seq`: the turn's 0-based place in the whole conversation, so a page of the rail can number its ticks from the start. */
export type SessionOutlineTurn = { id: string; seq: number; inputs: SessionOutlineInput[] };
export const OUTLINE_PAGE_TURNS = 32;
export type SessionOutlineCursor = { turnId: string; direction: 'older' | 'newer' };
export type SessionOutlineRequest = { beforeTurnId: string; cursor?: SessionOutlineCursor };
export type SessionOutlinePage = { turns: SessionOutlineTurn[]; older?: string; newer?: string };

/** One message item of a turn, as the outline reads it: in turn order, then item order. */
export type OutlineMessageRow = {
  turnId: string; referenceId: string | null; initiator: string | null;
  itemId: string; role: string; text: string | null; nativePrompt?: string;
};

/** Long enough for the rail's two-line prompt and four-line reply; the rest stays on the machine. */
export const OUTLINE_PROMPT_CHARS = 200;
export const OUTLINE_REPLY_CHARS = 320;

/** The first `chars` characters, without walking the rest of a long text. */
const preview = (text: string, chars: number) => text.length <= chars ? text : [...text.slice(0, 2 * chars)].slice(0, chars).join('');

function senderOf(facts: DeliveryReadFacts): SessionOutlineSender {
  return { ...(facts.sourceLink ? { sourceLink: facts.sourceLink } : {}), route: facts.route, from: facts.from, fromId: facts.fromId,
    ...(facts.fromType ? { fromType: facts.fromType } : {}), chatKind: facts.chatKind } as SessionOutlineSender;
}

type StoredInput = DisplayOutlineEntry['inputs'][number];

function promptPreview(text: string) {
  return {
    segments: readDeliveryEnvelope(text)?.segments.length ?? null,
    candidates: timelineRailCandidates(text).map(candidate => ({
      text: preview(candidate.text, OUTLINE_PROMPT_CHARS), sender: candidate.sender ? senderOf(candidate.sender) : null,
    })),
  };
}

/** A native receipt can change the small preview of an unopened page. Never read its body here. */
export function outlineInputWithReceipt({ nativePrompt, hidden, ...input }: StoredInput,
  receipt: (digest: string) => { text: string } | null | undefined,
): DisplayOutlineInput | undefined {
  if (!nativePrompt) return input;
  const original = receipt(nativePrompt);
  if (!original) return (hidden && input.segments === null) || !input.candidates.length ? undefined : input;
  const prompt = promptPreview(original.text);
  return (hidden && prompt.segments === null) || !prompt.candidates.length ? undefined : { ...input, ...prompt };
}

/** The outline of these messages' turns, oldest first. The same reading of a turn as the rail's own (`timelineTurnsFromTranscript`). */
export function outlineOfMessages(rows: readonly OutlineMessageRow[]): { id: string; inputs: StoredInput[] }[] {
  const turns: { id: string; inputs: StoredInput[] }[] = [];
  let turn: { id: string; inputs: StoredInput[] } | undefined, input: StoredInput | undefined, first = true;
  for (const row of rows) {
    if (typeof row.turnId !== 'string' || typeof row.itemId !== 'string') continue;
    if (turn?.id !== row.turnId) {
      turn = { id: row.turnId, inputs: [] };
      turns.push(turn);
      input = undefined;
      first = true;
    }
    const text = row.text ?? '';
    if (row.role === 'user') {
      // Every input ends the preceding preview, including one the rail does not show.
      input = undefined;
      const firstInput = first;
      first = false;
      const prompt = promptPreview(text);
      const hidden = row.initiator !== 'user';
      if (!row.nativePrompt && ((hidden && prompt.segments === null) || !prompt.candidates.length)) continue;
      const identity = { id: row.turnId, ...(row.referenceId ? { referenceId: row.referenceId } : {}) };
      input = { itemId: row.itemId, reference: messageReferenceId(identity, row.itemId) ?? row.itemId, first: firstInput,
        ...prompt, reply: '', ...(row.nativePrompt ? { nativePrompt: row.nativePrompt, ...(hidden ? { hidden } : {}) } : {}) };
      turn.inputs.push(input);
      continue;
    }
    if (input && !input.reply && row.role === 'assistant') input.reply = preview(timelineRailPreviewText(text), OUTLINE_REPLY_CHARS);
  }
  return turns.filter(one => one.inputs.length > 0);
}

/** The small rail projection written beside a turn in the segment directory. */
export function outlineEntryOfTurn(turn: TranscriptTurn, nativePromptItems?: readonly number[]): DisplayOutlineEntry {
  const native = new Set(nativePromptItems);
  const messages = turn.items.flatMap((item, at) => item.kind !== 'message' ? [] : [{
    turnId: turn.id, referenceId: turn.referenceId ?? null, initiator: turn.initiator ?? null, itemId: item.id, role: item.role,
    text: item.role === 'user' ? item.text : item.text.slice(0, 4 * OUTLINE_REPLY_CHARS),
    ...(native.has(at) ? { nativePrompt: item._meta?.[HOST_PROMPT_HASH] as string } : {}),
  }]);
  const inputs = outlineOfMessages(messages)[0]?.inputs ?? [];
  return { turnId: turn.id, seq: turn.seq, ...(turn.startedAt === undefined ? {} : { startedAt: turn.startedAt }), inputs };
}
