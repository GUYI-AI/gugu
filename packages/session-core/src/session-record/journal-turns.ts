import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordLocator, SessionRecordSource } from './contract';
import { coveredBy, ownIds, ranFrom, recordCallId, turnAnchor } from './runtime-turn';
import type { ToolApproval } from '../acp/models/turns/tool-calls';
import { hasRefs, resolveJournalTurn, type TranscriptPlace } from './journal-v2';

/**
 * A turn as the fold drew it (`foldJournal`): the record's turns it was drawn from (by row), and the journal's line.
 * `missing`: the references of a v2 journal turn the record did not hold once the session went on past it
 * (`resolveJournalTurn`), by key: what the runtime drew of them is to be filled in. `waiting`: the references of the last
 * turn the record does not hold yet, a message sent into it still to be written there: it is not stored until they are.
 */
export type FoldedTurn = { readonly turn: TranscriptTurn; readonly rows: readonly number[]; readonly line: number | null; readonly missing?: readonly string[];
  readonly waiting?: true };

/** Where a fold with no record says its references were looked for: nowhere, there being no transcript. */
const NO_TRANSCRIPT: TranscriptPlace = { path: null, read: false };

/**
 * A session's turns from Gugu's journal and its agent's record. The journal holds each turn its host ran, whole and as
 * drawn; what was drawn and in which order is the journal's to say, the host having seen it happen. The record gives:
 *
 * - the turns the journal does not cover (run before Gugu kept whole turns, or outside Gugu), each by when it ran
 *   (`ranFrom`) among the journal's: a message may wait long after it was sent, and a fork taken meanwhile writes the
 *   history it copies with a later time (a record turn with no start stays where it is);
 * - for a journaled turn, what only the record holds, by id (`withRecord`).
 *
 * A record turn is covered by a journaled turn (`coveredBy`) when it holds something the agent numbered in that turn, or
 * began while that turn ran. Which of its harness's ways of writing a turn the record used is never asked: a record
 * that writes one turn as several, or a message sent into a turn as a turn of its own, reads the same. Both lists keep
 * their own order, so this is a pure function of the two lists. `stored`: the turns are drawn to be stored, past
 * which nothing more comes for them (their references are settled). Each turn drawn says what it was drawn from (`rows`, the
 * record turns by their index in `turns`; `line`, the journal turn by its index in `journal`), so the fold can let both
 * go together.
 */
export function foldJournal(turns: readonly TranscriptTurn[], journal: readonly TranscriptTurn[], place: TranscriptPlace = NO_TRANSCRIPT, stored = false): FoldedTurn[] {
  if (journal.length === 0) return turns.map((turn, row) => ({ turn, rows: [row], line: null }));
  const byId = new Map<string, number>();
  journal.forEach((turn, index) => {
    if (!byId.has(`turn:${turn.id}`)) byId.set(`turn:${turn.id}`, index);
    for (const id of ownIds(turn)) if (!byId.has(id)) byId.set(id, index);
  });
  // Oldest first, to find the one that ran when a record turn began.
  const byStart = journal.flatMap((turn, index) => { const from = ranFrom(turn); return from === undefined ? [] : [{ turn, index, from }]; })
    .sort((a, b) => a.from - b.from);
  const covering = (turn: TranscriptTurn): number => {
    const named = byId.get(`turn:${turn.id}`);
    if (named !== undefined) return named;
    for (const id of ownIds(turn)) { const index = byId.get(id); if (index !== undefined) return index; }
    const began = ranFrom(turn);
    if (began === undefined) return -1;
    let low = 0;
    let high = byStart.length;
    while (low < high) { const middle = (low + high) >> 1; if (byStart[middle]!.from <= began) low = middle + 1; else high = middle; }
    const ran = byStart[low - 1];
    return ran && coveredBy(ran.turn)(turn) ? ran.index : -1;
  };
  const parts: number[][] = journal.map(() => []);
  const own: number[] = [];
  turns.forEach((turn, row) => { const index = covering(turn); if (index < 0) own.push(row); else parts[index]!.push(row); });
  const out: FoldedTurn[] = [];
  let next = 0;
  // A v2 turn's references are settled once the record went past it: a later journal turn, a record turn begun after it
  // ended, or the record's own end of it (an ended turn whose record ended too has nothing more coming), unless a message
  // sent into it (a steer) is still to be written: the record writes it as a turn of its own and ends the part before it
  // first. Until then the record may still be catching up with it (`resolveJournalTurn`).
  const lastOwn = own.length ? ranFrom(turns[own.at(-1)!]!) : undefined;
  const drawn = (index: number): FoldedTurn => {
    const turn = journal[index]!;
    const covered = parts[index]!.map(row => turns[row]!);
    if (!hasRefs(turn)) return { turn: withRecord(turn, covered), rows: parts[index]!, line: index };
    const settled = stored || index < journal.length - 1 || (lastOwn !== undefined && turn.endedAt !== undefined && lastOwn > turn.endedAt)
      || (turn.outcome !== undefined && covered.at(-1)?.outcome !== undefined && sentInto(covered) >= sentInto([turn]));
    const found = resolved(turn, covered, settled, place);
    return { turn: withRecord(found.turn, covered), rows: parts[index]!, line: index,
      ...(found.missing.length ? settled ? { missing: found.missing } : { waiting: true as const } : {}) };
  };
  for (const row of own) {
    const turn = turns[row]!;
    const began = ranFrom(turn);
    if (began !== undefined) {
      while (next < journal.length && (ranFrom(journal[next]!) ?? -Infinity) < began) out.push(drawn(next++));
    }
    out.push({ turn, rows: [row], line: null });
  }
  while (next < journal.length) out.push(drawn(next++));
  return out;
}

/** The messages sent into turns: the one that opened each, and any sent while it ran. */
function sentInto(turns: readonly TranscriptTurn[]): number {
  return turns.reduce((count, turn) => count + turn.items.filter((item) => item.kind === 'message' && item.role === 'user').length, 0);
}

const supplied = new WeakMap<TranscriptTurn, { parts: readonly TranscriptTurn[]; turn: TranscriptTurn }>();

const resolvedOf = new WeakMap<TranscriptTurn, { parts: readonly TranscriptTurn[]; settled: boolean; place: TranscriptPlace; value: ReturnType<typeof resolveJournalTurn> }>();

/** `resolveJournalTurn`, the same object for the same parts, so `withRecord` and the timeline see it unchanged. */
function resolved(turn: TranscriptTurn, parts: readonly TranscriptTurn[], settled: boolean, place: TranscriptPlace): ReturnType<typeof resolveJournalTurn> {
  const known = resolvedOf.get(turn);
  if (known && known.settled === settled && known.place === place && known.parts.length === parts.length && known.parts.every((part, index) => part === parts[index])) return known.value;
  const value = resolveJournalTurn(turn, parts, settled, place);
  resolvedOf.set(turn, { parts: [...parts], settled, place, value });
  return value;
}

/**
 * A journaled turn with what only its agent's record holds, from the record's turns it covers (`parts`, oldest first):
 * a call a legacy line holds whole, as the record wrote it (`withRecordedCalls`); the point a revert steps back to, on
 * the message that opened the turn; its terminals; and why it failed, when the runtime could name only a generic code. The same object for the same parts, so the timeline sees it unchanged.
 */
function withRecord(turn: TranscriptTurn, parts: readonly TranscriptTurn[]): TranscriptTurn {
  if (parts.length === 0) return turn;
  const known = supplied.get(turn);
  if (known && known.parts.length === parts.length && known.parts.every((part, index) => part === parts[index])) return known.turn;
  const anchor = parts.map(turnAnchor).find((one) => one !== null) ?? null;
  let opened = false;
  const anchored = (items: readonly TranscriptItem[]): TranscriptItem[] => items.map((item) => {
    if (item.kind === 'tool-group') return { ...item, children: anchored(item.children as TranscriptItem[]) } as TranscriptItem;
    if (item.kind === 'message' && item.role === 'user' && !opened) {
      opened = true;
      if (anchor !== null && item.revertAnchor === undefined) return { ...item, revertAnchor: anchor };
    }
    return item;
  });
  const items = anchored(withRecordedCalls(turn.items, parts));
  // The runtime says that and how the turn ended (turn-identity C6). An error it can name only by a generic code takes
  // the record's account of why, as the record wrote it (its detail and what it said), when the record has one.
  const bare = turn.outcome?.kind === 'error' && Object.keys(turn.outcome).every(key => key === 'kind' || key === 'reason');
  const why = parts.map((part) => part.outcome).findLast((outcome) => outcome?.kind === 'error' && (outcome.detail !== undefined || outcome.said !== undefined));
  const outcome = turn.outcome ? (bare && why ? why : turn.outcome) : parts.at(-1)!.outcome;
  const terminals = parts.findLast((part) => part.terminals)?.terminals;
  const next: TranscriptTurn = { ...turn, items, ...(outcome ? { outcome } : {}), ...(terminals ? { terminals } : {}) };
  supplied.set(turn, { parts: [...parts], turn: next });
  return next;
}

/**
 * @@@legacy-whole-calls - A tool call the journal holds whole, taken as the record wrote it (its whole output, its
 * pictures) under the id and place the journal drew it with. Only legacy lines hold whole a call the record has: v1
 * lines, and the old turn table's rows the export wrote whole. A v2 line refers to such a call (`resolveJournalTurn`),
 * and a call it holds whole is one the record lacks. Goes with v1 reading once every session is converted.
 */
function withRecordedCalls(items: readonly TranscriptItem[], parts: readonly TranscriptTurn[]): readonly TranscriptItem[] {
  const calls = new Map<string, TranscriptItem>();
  const learn = (list: readonly TranscriptItem[]): void => {
    for (const item of list) {
      if (item.kind === 'tool-group') { learn(item.children as TranscriptItem[]); continue; }
      const call = recordCallId(item);
      if (call) calls.set(`${item.kind}:${call}`, item);
    }
  };
  for (const part of parts) learn(part.items);
  if (calls.size === 0) return items;
  const copied = (list: readonly TranscriptItem[]): TranscriptItem[] => list.map((item) => {
    if (item.kind === 'tool-group') return { ...item, children: copied(item.children as TranscriptItem[]) } as TranscriptItem;
    if ('toolCallId' in item && typeof item.toolCallId === 'string') {
      const copy = calls.get(`${item.kind}:${item.toolCallId}`);
      // The answer a person gave on its approval card is the journal's alone (`ToolApproval`): the record's copy has none.
      const { approval } = item as { approval?: ToolApproval };
      return copy ? { ...copy, id: item.id, seq: item.seq, ...(approval ? { approval } : {}) } as TranscriptItem : item;
    }
    return item;
  });
  return copied(items);
}

/** The record of a session that has none of an agent's, only gugu's journal beside it. */
export function emptyRecordSource(locator: SessionRecordLocator): SessionRecordSource {
  return { locator, start: async () => {}, stop: () => {} };
}
