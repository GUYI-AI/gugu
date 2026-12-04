import { describe, expect, it } from 'vitest';

import type { TranscriptItem } from '../models/turns';
import { finalizeItems, foldItem, rebuildFoldItem, type FoldEvent } from './item-fold';

/** Deterministic generator: the same seed always gives the same event stream. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const KINDS = ['execute', 'read', 'read', 'search', 'delete', 'agent', null] as const;
const STATUSES = ['pending', 'in_progress', 'completed', 'failed', null] as const;

function events(seed: number, count: number): FoldEvent[] {
  const next = random(seed);
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const tools: string[] = [];
  const messages: string[] = [];
  const out: FoldEvent[] = [];
  for (let i = 0; i < count; i++) {
    const roll = next();
    if (roll < 0.2) {
      const id = messages.length && next() < 0.4 ? pick(messages) : `m${i}`;
      if (!messages.includes(id)) messages.push(id);
      out.push({ kind: 'message', role: next() < 0.9 ? 'assistant' : 'user', messageId: id, text: `text ${i}` });
    } else if (roll < 0.3) {
      out.push({ kind: 'thinking', messageId: next() < 0.5 ? `t${i}` : `t${i - 1}`, text: `thought ${i}` });
    } else if (roll < 0.6 || !tools.length) {
      // Parents name an earlier tool, a tool that has not arrived yet, or nothing.
      const parent = next() < 0.25 ? (next() < 0.6 && tools.length ? pick(tools) : `c${i + 3}`) : null;
      const id = next() < 0.1 && tools.length ? pick(tools) : `c${i}`;
      if (!tools.includes(id)) tools.push(id);
      const toolKind = pick(KINDS);
      out.push({
        kind: 'tool_call', toolCallId: id, title: toolKind === 'read' ? `Read f${i}` : `tool ${i}`, toolKind,
        // A declared deletion with a path is a patch: a kind the rebuild may reclassify.
        status: pick(STATUSES), parentToolCallId: parent,
        locations: toolKind === 'read' || toolKind === 'delete' ? [{ path: `f${i}` }] : [],
      } as FoldEvent);
    } else {
      const id = pick(tools);
      const roll2 = next();
      out.push({
        kind: 'tool_update', toolCallId: id, status: pick(STATUSES),
        ...(roll2 < 0.5 ? { outputText: `out ${i}` } : {}),
        ...(roll2 > 0.9 ? { toolKind: pick(KINDS) } : {}),
        ...(roll2 > 0.95 ? { parentToolCallId: tools.length ? pick(tools) : null } : {}),
      } as FoldEvent);
    }
  }
  return out;
}

describe('foldItem in place', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('leaves the same tree, key for key, as rebuilding it for every event (seed %i)', seed => {
    for (const stamped of [false, true]) {
      let items: TranscriptItem[] = [];
      events(seed, 600).forEach((event, at) => {
        const stampAt = stamped ? 1000 + at : undefined;
        const expected = rebuildFoldItem(items, event, 'turn', at, stampAt);
        const actual = foldItem(items, event, 'turn', at, stampAt);
        expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
        items = actual;
      });
    }
  });

  it('rebuilds a committed turn whose read group status lags its children', () => {
    let items: TranscriptItem[] = [];
    for (const [at, id] of ['r1', 'r2'].entries()) {
      items = foldItem(items, { kind: 'tool_call', toolCallId: id, title: `Read ${id}`, toolKind: 'read', status: 'in_progress',
        parentToolCallId: null, locations: [{ path: id }] }, 'turn', at);
    }
    items = finalizeItems(items, 5);
    // A patch in place (as a late background-task update does) changes a child without touching its group.
    const [group] = items as Array<TranscriptItem & { children: TranscriptItem[] }>;
    items = [{ ...group, children: [{ ...group.children[0], status: 'running' }, group.children[1]] } as TranscriptItem];
    const event: FoldEvent = { kind: 'message', role: 'assistant', messageId: 'late', text: 'late' };
    expect(JSON.stringify(foldItem(items, event, 'turn', 6))).toBe(JSON.stringify(rebuildFoldItem(items, event, 'turn', 6)));
  });
});
