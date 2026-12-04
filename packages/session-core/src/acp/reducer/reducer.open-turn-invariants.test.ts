import { describe, expect, it } from 'vitest';

import type { TranscriptItem } from '../models/turns';
import { foldItem, type FoldEvent } from './item-fold';
import { checkItems, checkOpenTurnItems } from './reducer';

const tool = (i: number, parent: string | null = null): FoldEvent => ({
  kind: 'tool_call', toolCallId: `c${i}`, title: `tool ${i}`, toolKind: i % 3 ? 'execute' : 'read', status: 'in_progress',
  parentToolCallId: parent, locations: [],
});

/** An open turn folded event by event, with the items before and after each event. */
function steps(count: number): Array<[TranscriptItem[], TranscriptItem[]]> {
  const out: Array<[TranscriptItem[], TranscriptItem[]]> = [];
  let items: TranscriptItem[] = [];
  for (let i = 0; i < count; i++) {
    const event: FoldEvent = i % 5 === 0 ? { kind: 'thinking', messageId: `t${i}`, text: 'hm' }
      : i % 5 === 1 ? { kind: 'message', role: 'assistant', messageId: `m${i}`, text: 'step' }
        : i % 5 === 2 ? tool(i, i > 10 && i % 7 === 2 ? `c${i - 5}` : null)
          : { kind: 'tool_update', toolCallId: `c${i - 1 - (i % 5 === 4 ? 1 : 0)}`, status: 'completed', outputText: 'ok' };
    const next = foldItem(items, event, 'turn', i);
    out.push([items, next]);
    items = next;
  }
  return out;
}

describe('open turn invariants', () => {
  it('checks each event against the previous list and agrees with a full check', () => {
    for (const [before, after] of steps(400)) {
      expect(() => checkOpenTurnItems(after, before)).not.toThrow();
      expect(() => checkItems(after)).not.toThrow();
    }
  });

  it.each([
    ['a repeated id', (items: TranscriptItem[]) => [...items, { ...items[1], seq: 10_000 }], 'duplicate item id'],
    ['an earlier seq', (items: TranscriptItem[]) => [...items, { ...items[1], id: 'late', seq: 0 }], 'not sorted by seq'],
    ['a second open thinking row', (items: TranscriptItem[]) =>
      [...items, { kind: 'thinking', id: 'open-1', seq: 10_001, segmentId: 'a', text: '', status: 'thinking', startedAt: 0 },
        { kind: 'thinking', id: 'open-2', seq: 10_002, segmentId: 'b', text: '', status: 'thinking', startedAt: 0 }] as TranscriptItem[],
      'multiple open thinking rows'],
  ])('fails on %s appended after a checked list', (_, broken, message) => {
    const [, items] = steps(60).at(-1)!;
    checkOpenTurnItems(items, undefined);
    expect(() => checkOpenTurnItems(broken(items), items)).toThrow(message);
  });
});
