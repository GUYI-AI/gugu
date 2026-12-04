import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordLocator, SessionRecordSource } from './contract';
import { sameTurnKeys } from './runtime-turn';

/**
 * The journal's whole turns placed among the record's folded turns by when they started: each journal turn goes
 * before the first record turn that started after it (a record turn with no start stays where it is). Both lists
 * keep their own order, so this is a pure function of the two files, the same on every read.
 *
 * `recorded`: turns the record holds too, journaled for what only the runtime knew of them, how they ended (an
 * engine that died mid-turn: the runtime's verdict, its exit code and stderr tail). Each gives its outcome to the
 * record turn that is the same turn (`sameTurnAs`) and started nearest to it, the last of equals: a prompt sent again
 * after it failed opens two turns alike, and the retry must not take the failure. One the record does not have (yet)
 * is shown whole. Such a turn ended abnormally, and the agent may have written less of it than the runtime streamed
 * (a killed agent writes nothing past the prompt): then the turn shows what the runtime saw (`endedAs`).
 */
export function withJournalTurns(turns: readonly TranscriptTurn[], journal: readonly TranscriptTurn[], recorded: readonly TranscriptTurn[] = []): TranscriptTurn[] {
  if (recorded.length > 0) {
    const nearest = nearestSameTurns(turns, recorded);
    const patched = [...turns];
    const unmatched: TranscriptTurn[] = [];
    recorded.forEach((turn, at) => {
      const index = nearest[at]!;
      if (index < 0) unmatched.push(turn);
      else patched[index] = withJournalOutcome(patched[index]!, turn);
    });
    turns = patched;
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

const ended = new WeakMap<TranscriptTurn, { by: TranscriptTurn; turn: TranscriptTurn }>();

/**
 * `turn` with the end `by` journaled for it; the same object on every read, so the timeline sees it unchanged. When
 * the record holds less of the agent's side than the runtime saw, the agent's side is the runtime's; the person's
 * message stays the record's.
 */
export function withJournalOutcome(turn: TranscriptTurn, by: TranscriptTurn): TranscriptTurn {
  const known = ended.get(turn);
  if (known?.by === by) return known.turn;
  const items = holdsLess(turn, by) ? [...turn.items.filter(isPrompt), ...by.items.filter(item => !isPrompt(item))] : turn.items;
  // The runtime says that and how the turn ended (turn-identity C6). An error it can name only by a generic code takes
  // the record's account of why, as the record wrote it (its detail and what it said), when the record has one.
  const bare = by.outcome?.kind === 'error' && Object.keys(by.outcome).every(key => key === 'kind' || key === 'reason');
  const why = turn.outcome?.kind === 'error' && (turn.outcome.detail !== undefined || turn.outcome.said !== undefined) ? turn.outcome : undefined;
  const outcome = by.outcome ? (bare && why ? why : by.outcome) : turn.outcome;
  const next = { ...turn, items, ...(outcome ? { outcome } : {}), ...(by.endedAt === undefined ? {} : { endedAt: by.endedAt }) };
  ended.set(turn, { by, turn: next });
  return next;
}

const isPrompt = (item: TranscriptTurn['items'][number]) => item.kind === 'message' && item.role === 'user';

/** The record's copy has fewer of the agent's items than the runtime's, or as many with less text. */
function holdsLess(record: TranscriptTurn, runtime: TranscriptTurn): boolean {
  const size = (turn: TranscriptTurn) => {
    const agent = turn.items.filter(item => !isPrompt(item));
    return { items: agent.length, text: agent.reduce((sum, item) => sum + ('text' in item && typeof item.text === 'string' ? item.text.length : 0), 0) };
  };
  const a = size(record);
  const b = size(runtime);
  return a.items < b.items || (a.items === b.items && a.text < b.text);
}

const NONE: readonly number[] = [];

/**
 * For each of `recorded`, the index of the turn in `turns` that is the same turn; -1 for none. The record's copy of a
 * turn the runtime named has its name (`@@@turn-identity`). A turn of either side without one (kept before turns were
 * named) is matched as it was: the one sharing what the agent numbered that started nearest to it, the last of equals.
 */
function nearestSameTurns(turns: readonly TranscriptTurn[], recorded: readonly TranscriptTurn[]): number[] {
  // By the name itself (`referenceId`): a journal line goes by its own id (`journalLineId`), not by the turn's.
  const byName = new Map(turns.flatMap((turn, index) => (turn.referenceId === undefined ? [] : [[turn.referenceId, index] as const])));
  const named = recorded.map((turn) => (turn.referenceId === undefined ? undefined : byName.get(turn.referenceId)));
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
