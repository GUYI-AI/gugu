import { HOST_PROMPT_HASH, ownMessageId } from '../acp/native-prompt';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { messageSources } from './source-reference';

/** A physical row is scoped to its archive generation. Live and journal locations use their own turn IDs. */
export function turnSourceKeys(turn: TranscriptTurn): string[] {
  const keys = new Set(['turn:' + turn.id, ...messageSources(turn).keys()]);
  for (const item of turn.items) {
    const native = ownMessageId(item);
    if (native) keys.add('provider:' + native);
    const digest = item.kind === 'message' && item.role === 'user' && item._meta?.[HOST_PROMPT_HASH];
    if (typeof digest === 'string') keys.add('receipt:' + digest);
  }
  return [...keys];
}

export type ArchivedSources = Record<string, number | readonly number[]>;

/** Segment and row are determined by the physical ordinal within this archive generation. */
export function indexSourceRow(sources: ArchivedSources, row: number, keys: Iterable<string>): void {
  for (const key of keys) {
    const old = sources[key];
    if (old === undefined) sources[key] = row;
    else if (typeof old === 'number') {
      if (old !== row) sources[key] = [old, row];
    } else if (old.at(-1) !== row) sources[key] = [...old, row];
  }
}

export class TurnSourceIndex<T> {
  private readonly locations = new Map<string, Set<T>>();
  private readonly entries = new Map<T, readonly string[]>();

  set(location: T, keys: readonly string[]): void {
    this.delete(location);
    this.entries.set(location, keys);
    for (const key of keys) {
      let group = this.locations.get(key);
      if (!group) this.locations.set(key, group = new Set());
      group.add(location);
    }
  }

  delete(location: T): void {
    for (const key of this.entries.get(location) ?? []) {
      const group = this.locations.get(key)!;
      group.delete(location);
      if (!group.size) this.locations.delete(key);
    }
    this.entries.delete(location);
  }

  matches(keys: readonly string[]): Set<T> {
    const result = new Set<T>();
    for (const key of keys) for (const location of this.locations.get(key) ?? []) result.add(location);
    return result;
  }
}
