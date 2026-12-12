import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import type { TimelineInsert } from './contract';
import { clientMessageIdOf, echoesIn, echoOf } from './inserts';

type Message = Extract<TranscriptItem, { kind: 'message' }>;

/**
 * Which standalone inputs have a user message of their own already. This only hides a
 * duplicate row; it never acknowledges a delivery. Only positive evidence survives a
 * page leaving memory. The journal names a line by key, the record by its absolute row
 * in this generation (not its seq, which moves when a journal line arrives).
 */
export class InsertEchoes {
  private inputs: readonly TimelineInsert[] = [];
  private readonly journal = new Map<string, Set<string>>();
  private readonly record = new Map<number, Set<string>>();
  private readonly counts = new Map<string, number>();
  private checked = new WeakMap<readonly TranscriptItem[], Set<string>>();
  private live: readonly Message[] = [];
  private readonly liveIds = new Set<string>();
  private changes = 0;

  /** A page learning that an input is already shown can retire its published placeholder. */
  get revision(): number { return this.changes; }

  private get needed(): boolean { return this.inputs.length > 0; }

  has(id: string): boolean {
    return this.counts.has(id) || this.liveIds.has(id);
  }

  /** Only new and revised inputs need to look back through the journal. */
  sync(inputs: readonly TimelineInsert[], journal: ReadonlyMap<string, TranscriptTurn>): boolean {
    const prior = new Map(this.inputs.map(input => [input.id, input.text]));
    const added = inputs.filter(input => prior.get(input.id) !== input.text);
    if (!added.length && prior.size === inputs.length) return false;
    this.inputs = inputs;
    this.checked = new WeakMap();
    const kept = new Set(inputs.filter(input => prior.get(input.id) === input.text).map(input => input.id));
    this.retain(this.record, kept);
    this.retain(this.journal, kept);
    // Even a whole queue arriving at open costs one pass over the journal.
    if (added.length) {
      for (const [key, turn] of journal) {
        for (const id of echoesIn(turn.items, added).keys()) this.add(this.journal, key, id);
      }
    }
    this.live = [];
    this.liveIds.clear();
    return true;
  }

  /** A replacement removes just this line's contribution, including when another copy survives. */
  wrote(key: string, turn: TranscriptTurn): void {
    if (!this.needed) return;
    this.drop(this.journal, key);
    for (const id of this.matches(turn)) this.add(this.journal, key, id);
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

  /** Replace only the rows this read saw. An unseen segment supplies no negative evidence. */
  read(from: number, to: number, turns: readonly TranscriptTurn[], rowOf: (seq: number) => number): void {
    if (!this.needed) return;
    const next = new Map<number, Set<string>>();
    for (const turn of turns) {
      const ids = this.matches(turn);
      if (ids.size) next.set(rowOf(turn.seq), ids);
    }
    for (const [row, ids] of this.record) {
      if (row >= from && row < to && next.get(row) !== ids) this.drop(this.record, row);
    }
    for (const [row, ids] of next) if (!this.record.has(row)) {
      this.record.set(row, ids);
      for (const id of ids) this.count(id);
    }
  }

  reset(source: 'journal' | 'record'): void {
    if (source === 'journal') this.retain(this.journal, new Set());
    else this.retain(this.record, new Set());
    this.checked = new WeakMap();
  }

  private matches(turn: TranscriptTurn): Set<string> {
    let ids = this.checked.get(turn.items);
    if (!ids) this.checked.set(turn.items, ids = new Set(echoesIn(turn.items, this.inputs).keys()));
    return ids;
  }

  private add<K>(source: Map<K, Set<string>>, key: K, id: string): void {
    let ids = source.get(key);
    if (!ids) source.set(key, ids = new Set());
    if (ids.has(id)) return;
    ids.add(id);
    this.count(id);
  }

  private count(id: string): void {
    const n = this.counts.get(id) ?? 0;
    if (!n) this.changes++;
    this.counts.set(id, n + 1);
  }

  private drop<K>(source: Map<K, Set<string>>, key: K): void {
    for (const id of source.get(key) ?? []) {
      const count = this.counts.get(id)! - 1;
      if (count) this.counts.set(id, count);
      else { this.counts.delete(id); this.changes++; }
    }
    source.delete(key);
  }

  private retain<K>(source: Map<K, Set<string>>, kept: Set<string>): void {
    for (const [key, ids] of [...source]) {
      this.drop(source, key);
      for (const id of ids) if (kept.has(id)) this.add(source, key, id);
    }
  }
}
