import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { HOST_PROMPT_HASH } from '../acp/native-prompt-key';
import { ownMessageId } from '../acp/native-prompt';

/**
 * The turn a running agent is in, as its runtime holds it, shown in place of the record's copy of that turn.
 *
 * A record gets a turn line by line, after the agent wrote it; the runtime has the whole turn as it happens (calls in
 * flight, the message being written). So while the runtime has a turn in progress, the timeline shows the runtime's,
 * and the turns at the tail that it covers (`coveredBy`) step aside. The first turn from the end that it does not cover
 * stays. Earlier turns stay too, except for exact copies by id. A turn the runtime let go of stays drawn until the journal has
 * it as drawn (`foldJournal`), or until the runtime's turn holds its message: a prompt the agent refused is taken
 * back and sent again, and a message is in one turn.
 */

/**
 * Whether a turn is `turn`, or a part of it, as another source holds it: it goes by `turn`'s id; or it holds something
 * the agent numbered in `turn` (`ownIds`); or it began while `turn` ran. The words in it are never read, and neither is
 * how its source cuts turns: a record that writes a message sent into a running turn as a turn of its own began while
 * that turn ran. Both starts are the clock of the device the agent runs on (`ranFrom`): no other clock is compared.
 */
export function coveredBy(turn: TranscriptTurn, until: number = turn.endedAt ?? Infinity): (other: TranscriptTurn) => boolean {
  const ids = new Set(ownIds(turn));
  return (other) => {
    if (other.id === turn.id) return true;
    if (ownIds(other).some((id) => ids.has(id))) return true;
    const from = ranFrom(turn);
    const began = ranFrom(other);
    return from !== undefined && began !== undefined && began >= from && began <= until;
  };
}

/** When a turn began on the device its agent runs on: by its runtime's clock, or its record's. */
export function ranFrom(turn: TranscriptTurn): number | undefined {
  return turn.openedAt ?? turn.startedAt;
}

/**
 * `turns` without their tail turns that `turn` covers, for whoever draws `turn` itself. `before`: the turns that had
 * ended when `turn` started (`endedTurnIds`, taken then). None of them is a part of it, whatever it holds.
 */
export function withoutCopiesOf(turns: readonly TranscriptTurn[], turn: TranscriptTurn, before?: ReadonlySet<string>, until?: number): TranscriptTurn[] {
  const covers = coveredBy(turn, until);
  let end = turns.length;
  while (end > 0 && !before?.has(turns[end - 1]!.id) && covers(turns[end - 1]!)) end -= 1;
  return turns.slice(0, end);
}

/**
 * A turn of the runtime drawn in place of the record's copies of it. `before`: see `withoutCopiesOf`. `until`: when the
 * runtime let go of it, by the same device's clock; a turn it still runs has none, and what begins later is not its.
 */
export type DrawnTurn = { turn: TranscriptTurn; before: ReadonlySet<string>; until?: number };

/** `turns` with each drawn turn, oldest first, in place of its copies. */
export function withDrawnTurns(turns: readonly TranscriptTurn[], drawn: readonly DrawnTurn[]): TranscriptTurn[] {
  if (drawn.length === 0) return [...turns];
  let rest = turns;
  // The newest first: its copies are the ones at the tail.
  for (let index = drawn.length - 1; index >= 0; index -= 1) rest = withoutCopiesOf(rest, drawn[index]!.turn, drawn[index]!.before, drawn[index]!.until);
  // A receipt can name a record turn behind an unrelated, already ended turn. That boundary stops the tail
  // scan, but publishing two versions under one id makes each unchanged update send the other version.
  const ids = new Set(drawn.map(({ turn }) => turn.id));
  const result = rest.filter((turn) => !ids.has(turn.id));
  for (const { turn } of drawn) result.push(turn);
  return result;
}

/**
 * Whether the turn the runtime runs is `held`, a turn it let go of, started again: it goes by the same id, or it holds
 * a message of `held` under the id the host gave that message. A message is in one turn, so `held` was taken back.
 */
export function tookOver(running: TranscriptTurn, held: TranscriptTurn): boolean {
  if (running.id === held.id) return true;
  const sent = new Set(held.items.flatMap((item) => item.kind === 'message' && item.role === 'user' ? [item.id] : []));
  return sent.size > 0 && running.items.some((item) => item.kind === 'message' && item.role === 'user' && sent.has(item.id));
}

/** The turns that have ended: what a turn starting now cannot be a copy of (`withoutCopiesOf`). */
export function endedTurnIds(turns: readonly TranscriptTurn[]): Set<string> {
  return new Set(turns.filter((turn) => turn.outcome !== undefined || turn.endedAt !== undefined).map((turn) => turn.id));
}

/**
 * The agent's own name for a turn, where its harness gives one to both the runtime and the record: the point a revert
 * steps back to, on the message that opened the turn (Codex: the turn id; Claude: that message's id). Null when the
 * turn carries none (a harness without one, or a runtime turn whose receipt has not come yet).
 */
export function turnAnchor(turn: Pick<TranscriptTurn, 'items'>): string | null {
  const first = turn.items.find((item): item is Extract<TranscriptItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user');
  return first?.revertAnchor ?? null;
}

// @@@command-completion - the reducer creates the completion row on the turn it updates. Its synthetic
// id names no separate tool invocation in that turn's record. Only the launch has a call to look up.
export function recordCallId(item: { kind?: string; toolCallId?: unknown }): string | undefined {
  return item.kind !== 'background-command-done-tool-call' && typeof item.toolCallId === 'string' ? item.toolCallId : undefined;
}

const ownIdsOf = new WeakMap<TranscriptTurn, readonly string[]>();

/**
 * What happened in a turn, by the ids its agent gave: its tool calls, its messages and thinking, its context
 * compactions, and the person's messages as the agent numbered them. Not the end of a background command: that names a
 * call of the turn that started it. Not a receipt: that is a digest of words, and the same words open two turns.
 */
export function ownIds(turn: TranscriptTurn): readonly string[] {
  let ids = ownIdsOf.get(turn);
  if (!ids) {
    const found = new Set<string>();
    const visit = (item: { kind?: string; id?: string; role?: string; _meta?: Record<string, unknown>; toolCallId?: string; compactionId?: string; children?: unknown[] }) => {
      const call = recordCallId(item);
      if (call) found.add(`tool:${call}`);
      if (item.kind === 'compaction' && item.compactionId) found.add(`compaction:${item.compactionId}`);
      const own = ownMessageId(item);
      if (own) found.add(`message:${own}`);
      for (const child of item.children ?? []) visit(child as typeof item);
    };
    for (const item of turn.items) visit(item as Parameters<typeof visit>[0]);
    ids = [...found];
    ownIdsOf.set(turn, ids);
  }
  return ids;
}

/**
 * What an agent itself numbered in a turn: tool calls, its messages, its context compactions (a `/compact` turn holds
 * nothing else), the person's native message; and the receipt of the native prompt the person's message was sent as
 * (`host-prompts.ts`), which the runtime and the record both carry.
 */
export function identityKeys(turn: Pick<TranscriptTurn, 'items'>): Set<string> {
  const keys = new Set<string>();
  const visit = (item: { kind?: string; id?: string; role?: string; _meta?: Record<string, unknown>; toolCallId?: string; compactionId?: string; children?: unknown[] }) => {
    const call = recordCallId(item);
    if (call) keys.add(`tool:${call}`);
    if (item.kind === 'compaction' && item.compactionId) keys.add(`compaction:${item.compactionId}`);
    if ((item.kind === 'message' || item.kind === 'thinking') && item.id) {
      // The turn id in an item id differs between the runtime and a record; the agent's message id does not.
      const own = ownMessageId(item);
      if (own) keys.add(`message:${own}`);
      const receipt = item.role === 'user' ? item._meta?.[HOST_PROMPT_HASH] : undefined;
      if (typeof receipt === 'string') keys.add(`receipt:${receipt}`);
    }
    for (const child of item.children ?? []) visit(child as typeof item);
  };
  for (const item of turn.items) visit(item as Parameters<typeof visit>[0]);
  return keys;
}

/**
 * 一份完整的时间线(`TranscriptTurn[]`,按序)里正在进行的那一轮和定稿的历史 —— 会话页、手机、旁观视图同一条规矩。
 * `activeTurnId` 是运行时报的那一轮(`TimelineRuntime.activeTurnId`,null = 没有在跑的);运行时不报(undefined)
 * 时,最后一轮还没收尾(没有 `outcome`)就算正在进行。
 */
export function splitActiveTurn(turns: readonly TranscriptTurn[], activeTurnId?: string | null): { settled: readonly TranscriptTurn[]; active: TranscriptTurn | null } {
  if (activeTurnId !== undefined) {
    const active = activeTurnId === null ? undefined : turns.find(turn => turn.id === activeTurnId);
    return active ? { settled: turns.filter(turn => turn !== active), active } : { settled: turns, active: null };
  }
  const last = turns.at(-1);
  return last && !last.outcome ? { settled: turns.slice(0, -1), active: last } : { settled: turns, active: null };
}
