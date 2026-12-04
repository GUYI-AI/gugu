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

type Pick = <T>(values: readonly T[]) => T;

function rowEvent(next: () => number, pick: Pick, messages: string[], i: number): FoldEvent {
  if (next() < 0.67) {
    const id = messages.length && next() < 0.4 ? pick(messages) : `m${i}`;
    if (!messages.includes(id)) messages.push(id);
    return { kind: 'message', role: next() < 0.9 ? 'assistant' : 'user', messageId: id, text: `text ${i}` };
  }
  return { kind: 'thinking', messageId: next() < 0.5 ? `t${i}` : `t${i - 1}`, text: `thought ${i}` };
}

function toolCall(next: () => number, pick: Pick, tools: string[], i: number): FoldEvent {
  // Parents name an earlier tool, a tool that has not arrived yet, or nothing.
  const later = next() < 0.6 && tools.length ? pick(tools) : `c${i + 3}`;
  const parent = next() < 0.25 ? later : null;
  const id = next() < 0.1 && tools.length ? pick(tools) : `c${i}`;
  if (!tools.includes(id)) tools.push(id);
  const toolKind = pick(KINDS);
  const located = toolKind === 'read' || toolKind === 'delete';
  // A declared deletion with a path is a patch: a kind the rebuild may reclassify.
  return {
    kind: 'tool_call', toolCallId: id, title: toolKind === 'read' ? `Read f${i}` : `tool ${i}`, toolKind,
    status: pick(STATUSES), parentToolCallId: parent, locations: located ? [{ path: `f${i}` }] : [],
  } as FoldEvent;
}

function toolUpdate(next: () => number, pick: Pick, tools: string[], i: number): FoldEvent {
  const roll = next();
  return {
    kind: 'tool_update', toolCallId: pick(tools), status: pick(STATUSES),
    ...(roll < 0.5 ? { outputText: `out ${i}` } : {}),
    ...(roll > 0.9 ? { toolKind: pick(KINDS) } : {}),
    ...(roll > 0.95 ? { parentToolCallId: pick(tools) } : {}),
  } as FoldEvent;
}

function events(seed: number, count: number): FoldEvent[] {
  const next = random(seed);
  const pick: Pick = values => values[Math.floor(next() * values.length)]!;
  const tools: string[] = [];
  const messages: string[] = [];
  return Array.from({ length: count }, (_, i) => {
    const roll = next();
    if (roll < 0.3) return rowEvent(next, pick, messages, i);
    if (roll < 0.6 || !tools.length) return toolCall(next, pick, tools, i);
    return toolUpdate(next, pick, tools, i);
  });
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
