import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordLocator, SessionRecordSource } from './contract';
import { continues } from './inserts';
import { sameTurnKeys, turnAnchor } from './runtime-turn';

/**
 * The journal's whole turns placed among the record's folded turns by when they started: each journal turn goes
 * before the first record turn that started after it (a record turn with no start stays where it is). Both lists
 * keep their own order, so this is a pure function of the two files, the same on every read.
 *
 * `recorded`: turns the record holds too, journaled by the host as it drew them. Each stands in the place of the
 * record turn that is the same turn (`sameTurnAs`) and started nearest to it, the last of equals: a prompt sent again
 * after it failed opens two turns alike, and the retry must not take the failure. One the record does not have (yet)
 * is shown whole, by when it started. A record turn that is only more of a journaled one is left out (`continues`).
 */
export function withJournalTurns(turns: readonly TranscriptTurn[], journal: readonly TranscriptTurn[], recorded: readonly TranscriptTurn[] = []): TranscriptTurn[] {
  if (recorded.length > 0) {
    const nearest = nearestSameTurns(turns, recorded);
    const patched = [...turns];
    const unmatched: TranscriptTurn[] = [];
    const taken = new Set<number>();
    recorded.forEach((turn, at) => {
      const index = nearest[at]!;
      if (index < 0) unmatched.push(turn);
      else { patched[index] = drawnAs(patched[index]!, turn); taken.add(index); }
    });
    // A record turn no journal turn stands for, that is only more of one of them (`continues`), was drawn there.
    turns = patched.filter((turn, index) => taken.has(index) || !recorded.some((one) => continues(turn, one)));
    journal = unmatched.length === 0 ? journal : [...journal, ...unmatched].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  }
  if (journal.length === 0) return [...turns];
  const out: TranscriptTurn[] = [];
  let next = 0;
  for (const turn of turns) {
    if (turn.startedAt !== undefined) {
      while (next < journal.length && (journal[next]!.startedAt ?? -Infinity) < turn.startedAt) out.push(journal[next++]!);
    }
    out.push(turn);
  }
  while (next < journal.length) out.push(journal[next++]!);
  return out;
}

const drawn = new WeakMap<TranscriptTurn, { by: TranscriptTurn; turn: TranscriptTurn }>();

/**
 * The record's `turn` as its host journaled it (`by`): the journal's turn, in the record turn's place. What was drawn
 * and in which order is the journal's to say, the host having seen it happen. The record gives what only it holds: a
 * tool call as it wrote it (its whole output, its pictures), the name of the turn on the message that opened it, and
 * its terminals. The same object on every read, so the timeline sees it unchanged.
 */
function drawnAs(turn: TranscriptTurn, by: TranscriptTurn): TranscriptTurn {
  const known = drawn.get(turn);
  if (known?.by === by) return known.turn;
  const calls = new Map<string, TranscriptItem>();
  const learn = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      if (item.kind === 'tool-group') learn(item.children as TranscriptItem[]);
      else if ('toolCallId' in item && typeof item.toolCallId === 'string') calls.set(item.toolCallId, item);
    }
  };
  learn(turn.items);
  const anchor = turnAnchor(turn);
  let opened = false;
  const withRecord = (items: readonly TranscriptItem[]): TranscriptItem[] => items.map((item) => {
    if (item.kind === 'tool-group') return { ...item, children: withRecord(item.children as TranscriptItem[]) } as TranscriptItem;
    // The record's copy of a call, under the id and place it was drawn with.
    if ('toolCallId' in item && typeof item.toolCallId === 'string') { const copy = calls.get(item.toolCallId); return copy ? { ...copy, id: item.id, seq: item.seq } as TranscriptItem : item; }
    if (isPrompt(item) && !opened) {
      opened = true;
      if (anchor !== null && item.kind === 'message' && item.revertAnchor === undefined) return { ...item, revertAnchor: anchor };
    }
    return item;
  });
  // The runtime says that and how the turn ended (turn-identity C6). An error it can name only by a generic code takes
  // the record's account of why, as the record wrote it (its detail and what it said), when the record has one.
  const bare = by.outcome?.kind === 'error' && Object.keys(by.outcome).every(key => key === 'kind' || key === 'reason');
  const why = turn.outcome?.kind === 'error' && (turn.outcome.detail !== undefined || turn.outcome.said !== undefined) ? turn.outcome : undefined;
  const outcome = by.outcome ? (bare && why ? why : by.outcome) : turn.outcome;
  const next: TranscriptTurn = { ...by, seq: turn.seq, items: withRecord(by.items), ...(outcome ? { outcome } : {}),
    ...(turn.terminals ? { terminals: turn.terminals } : {}) };
  drawn.set(turn, { by, turn: next });
  return next;
}

const isPrompt = (item: TranscriptItem) => item.kind === 'message' && item.role === 'user';

const NONE: readonly number[] = [];

/**
 * For each of `recorded`, the index of the turn in `turns` that is the same turn; -1 for none. The record's copy of a
 * turn the runtime named has its name (`@@@turn-identity`). A turn of either side without one (kept before turns were
 * named) is matched as it was: the one sharing what the agent numbered that started nearest to it, the last of equals.
 */
function nearestSameTurns(turns: readonly TranscriptTurn[], recorded: readonly TranscriptTurn[]): number[] {
  // By the name itself (`referenceId`): an unnamed turn's journal line goes by its own id (`journalLineId`), not by the
  // turn's. A copy under the very id of a named turn is that turn too, as for `sameTurnAs`.
  const byName = new Map(turns.flatMap((turn, index) => (turn.referenceId === undefined ? [] : [[turn.referenceId, index] as const])));
  const byId = new Map(turns.map((turn, index) => [turn.id, index] as const));
  const named = recorded.map((turn) => (turn.referenceId === undefined ? undefined : byName.get(turn.referenceId) ?? byId.get(turn.id)));
  const wanted = new Map<string, number[]>();
  recorded.forEach((turn, at) => {
    if (named[at] !== undefined) return;
    for (const key of sameTurnKeys(turn)) {
      const list = wanted.get(key);
      if (list) list.push(at);
      else wanted.set(key, [at]);
    }
  });
  const distance = (a: TranscriptTurn, b: TranscriptTurn) =>
    a.startedAt === undefined || b.startedAt === undefined ? Infinity : Math.abs(a.startedAt - b.startedAt);
  const nearest = recorded.map((_, at) => named[at] ?? -1);
  turns.forEach((turn, index) => {
    // A turn with a name of its own is no other turn's copy.
    if (turn.referenceId !== undefined) return;
    for (const key of sameTurnKeys(turn)) {
      for (const at of wanted.get(key) ?? NONE) {
        const best = nearest[at]!;
        if (best < 0 || distance(turn, recorded[at]!) <= distance(turns[best]!, recorded[at]!)) nearest[at] = index;
      }
    }
  });
  return nearest;
}

/** The record of a session that has none of an agent's, only gugu's journal beside it. */
export function emptyRecordSource(locator: SessionRecordLocator): SessionRecordSource {
  return { locator, start: async () => {}, stop: () => {} };
}
