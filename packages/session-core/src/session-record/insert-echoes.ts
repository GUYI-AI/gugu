import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { TimelineInsert } from './contract';
import { clientMessageIdOf, echoesIn, echoOf } from './inserts';

type Message = Extract<TranscriptItem, { kind: 'message' }>;

/**
 * Which standalone inputs have a user message of their own among the turns held in memory: the runtime's, the tail's and
 * those that left it just now. This only keeps the two from being drawn side by side until the host has written down
 * that the input is there (@@@one-echo-judgement); it judges no delivery, and no stored turn is read for it.
 */
export class InsertEchoes {
  private inputs: readonly TimelineInsert[] = [];
  private readonly shown = new Map<number, Set<string>>();
  private readonly counts = new Map<string, number>();
  private checked = new WeakMap<readonly TranscriptItem[], Set<string>>();
  private live: readonly Message[] = [];
  private readonly liveIds = new Set<string>();

  private get needed(): boolean { return this.inputs.length > 0; }

  has(id: string): boolean {
    return this.counts.has(id) || this.liveIds.has(id);
  }

  /** Whether a turn at a place before `below` holds it. */
  hasBefore(id: string, below: number): boolean {
    return [...this.shown].some(([seq, ids]) => seq < below && ids.has(id));
  }

  /** The inputs now; evidence for one whose words changed is read again, from the turns as they are read next. */
  sync(inputs: readonly TimelineInsert[]): void {
    const prior = new Map(this.inputs.map(input => [input.id, input.text]));
    const added = inputs.filter(input => prior.get(input.id) !== input.text);
    if (!added.length && prior.size === inputs.length) return;
    this.inputs = inputs;
    this.checked = new WeakMap();
    const kept = new Set(inputs.filter(input => prior.get(input.id) === input.text).map(input => input.id));
    for (const [seq, ids] of [...this.shown]) {
      this.drop(seq);
      const still = new Set([...ids].filter(id => kept.has(id)));
      if (still.size) this.add(seq, still);
    }
    this.live = [];
    this.liveIds.clear();
  }

  /** Only the unadorned user messages of the running and held turns. A fresh object
   * on each streamed fragment need not mean that any of their identities changed. */
  running(turns: readonly TranscriptTurn[]): void {
    if (!this.needed) return;
    const users = turns.flatMap(turn => turn.items.filter((item): item is Message => item.kind === 'message' && item.role === 'user'));
    if (users.length === this.live.length && users.every((item, i) => {
      const last = this.live[i]!;
      return last === item || (last.id === item.id && last.text === item.text && clientMessageIdOf(last) === clientMessageIdOf(item));
    })) return;
    this.live = users;
    this.liveIds.clear();
    if (!users.length) return;
    for (const input of this.inputs) if (echoOf(input, users)) this.liveIds.add(input.id);
  }

  /** The turns at places `from`…`to` as read now: theirs replaces what was seen there. An unread place keeps its evidence. */
  read(from: number, to: number, turns: readonly TranscriptTurn[], placeOf: (seq: number) => number): void {
    if (!this.needed) return;
    const next = new Map<number, Set<string>>();
    for (const turn of turns) {
      const ids = this.matches(turn);
      if (ids.size) next.set(placeOf(turn.seq), ids);
    }
    for (const [seq, ids] of [...this.shown]) if (seq >= from && seq < to && next.get(seq) !== ids) this.drop(seq);
    for (const [seq, ids] of next) if (!this.shown.has(seq)) this.add(seq, ids);
  }

  /** A new fold: nothing seen of the old one stands. */
  reset(): void {
    for (const seq of [...this.shown.keys()]) this.drop(seq);
    this.checked = new WeakMap();
  }

  private matches(turn: TranscriptTurn): Set<string> {
    let ids = this.checked.get(turn.items);
    if (!ids) this.checked.set(turn.items, ids = new Set(echoesIn(turn.items, this.inputs).keys()));
    return ids;
  }

  private add(seq: number, ids: Set<string>): void {
    this.shown.set(seq, ids);
    for (const id of ids) {
      const n = this.counts.get(id) ?? 0;
      this.counts.set(id, n + 1);
    }
  }

  private drop(seq: number): void {
    for (const id of this.shown.get(seq) ?? []) {
      const count = this.counts.get(id)! - 1;
      if (count) this.counts.set(id, count);
      else this.counts.delete(id);
    }
    this.shown.delete(seq);
  }
}
