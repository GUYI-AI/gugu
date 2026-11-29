import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordLocator, SessionRecordSource } from './contract';
import { deliveredSend, replyItems } from './reply-process';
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
  return placeJournal(turns, journal, recorded).map(answered);
}

function placeJournal(turns: readonly TranscriptTurn[], journal: readonly TranscriptTurn[], recorded: readonly TranscriptTurn[]): TranscriptTurn[] {
  if (recorded.length > 0) {
    const nearest = nearestSameTurns(turns, recorded);
    const patched = [...turns];
    const unmatched: TranscriptTurn[] = [];
    recorded.forEach((turn, at) => {
      const index = nearest[at]!;
      if (index < 0) unmatched.push(turn);
      else patched[index] = endedAs(patched[index]!, turn);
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
function endedAs(turn: TranscriptTurn, by: TranscriptTurn): TranscriptTurn {
  const known = ended.get(turn);
  if (known?.by === by) return known.turn;
  const items = holdsLess(turn, by) ? [...turn.items.filter(isPrompt), ...by.items.filter(item => !isPrompt(item))] : turn.items;
  // An error the agent recorded is its own account of how the turn ended (CodeBuddy answers an empty model stream
  // with `cancelled`, yet records the error): the runtime's verdict fills in only where the record has none.
  const outcome = turn.outcome?.kind === 'error' ? turn.outcome : by.outcome ?? turn.outcome;
  const next = { ...turn, items, ...(outcome ? { outcome } : {}), ...(by.endedAt === undefined ? {} : { endedAt: by.endedAt }) };
  ended.set(turn, { by, turn: next });
  return next;
}

const isPrompt = (item: TranscriptTurn['items'][number]) => item.kind === 'message' && item.role === 'user';

const answeredTurns = new WeakMap<TranscriptTurn, TranscriptTurn>();

/**
 * The agent answered through a send that went out (a chat, a session, or its owner's private chat), then the model's
 * next step came back empty (CodeBuddy records `category: empty_model_response` and ends the turn): the turn did what
 * it was for, so it ended, not failed, whether or not the runtime journaled it. The error stays in the agent's record
 * and the journal. Any other error is shown as the turn's end. The same object on every read.
 * @@@answered-then-empty — moves into the reducer with the reply rule when one owner decides turns and replies.
 */
function answered(turn: TranscriptTurn): TranscriptTurn {
  if (turn.outcome?.kind !== 'error' || turn.outcome.emptyResponse !== true || !replyItems(turn).some(deliveredSend)) return turn;
  let next = answeredTurns.get(turn);
  if (!next) answeredTurns.set(turn, next = { ...turn, outcome: { kind: 'done' } });
  return next;
}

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
 * For each of `recorded`, the index of the turn in `turns` that is the same turn and started nearest to it, the last
 * of equals; -1 for none. One pass over `turns`, looking up only the keys `recorded` has.
 */
function nearestSameTurns(turns: readonly TranscriptTurn[], recorded: readonly TranscriptTurn[]): number[] {
  const wanted = new Map<string, number[]>();
  recorded.forEach((turn, at) => {
    for (const key of sameTurnKeys(turn)) {
      const list = wanted.get(key);
      if (list) list.push(at);
      else wanted.set(key, [at]);
    }
  });
  const distance = (a: TranscriptTurn, b: TranscriptTurn) =>
    a.startedAt === undefined || b.startedAt === undefined ? Infinity : Math.abs(a.startedAt - b.startedAt);
  const nearest = recorded.map(() => -1);
  turns.forEach((turn, index) => {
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
