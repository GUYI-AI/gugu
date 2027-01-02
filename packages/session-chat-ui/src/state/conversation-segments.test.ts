import { describe, expect, it } from 'vitest';
import type { ChatItem, TranscriptTurn } from '@session-chat/model';
import { continuedSteps, joinContinuedTurns, planConversationSegments } from './conversation-segments';

const say = (id: string, at: number) => ({ kind: 'message', seq: at, id, role: 'user', text: id, at }) as ChatItem;
const run = (id: string, at: number, completedAt?: number, name = 'Bash') => ({
  kind: 'unknown-tool-call', seq: at, id, toolCallId: id, title: name, name, toolKind: 'other', at,
  status: completedAt === undefined ? 'running' : 'done', ...(completedAt === undefined ? {} : { completedAt }),
}) as ChatItem;

/** The lines and messages in order: a line is the ids of its steps. */
function lines(items: ChatItem[], active: boolean, endedAt?: number) {
  const turn = { id: 't', seq: 0, initiator: 'user', startedAt: 0, items, ...(endedAt === undefined ? {} : { endedAt }) } as TranscriptTurn;
  return planConversationSegments(turn, active).map(block => block.kind === 'input' ? block.item.id : block.items.map(item => item.id));
}

it('starts work after recorded compaction time without inventing a clock for undated events', () => {
  const after = (unclockedStart?: true) => {
    const turn = { id: 't', seq: 0, initiator: 'user', startedAt: 0, items: [
      { kind: 'compaction', id: 'c', compactionId: 'c', seq: 0, summary: '', status: 'completed', startedAt: 0,
        durationMs: 120_000, unclockedStart }, say('queued', 60_000),
    ] } as TranscriptTurn;
    const block = planConversationSegments(turn, true).at(-1);
    return block?.kind === 'segment' ? block.startedAt : undefined;
  };
  expect(after()).toBe(120_000);
  expect(after(true)).toBe(60_000);
});

describe('an answered approval', () => {
  it('stands on its own ahead of the call it answered, which stays in the work below', () => {
    const asked = { ...run('write', 3, 4), approval: { title: 'write', answer: 'allow_once' } } as ChatItem;
    expect(lines([say('ask', 0), run('read', 1, 2), asked], false, 5))
      .toEqual(['ask', ['read'], 'write:approval', ['write']]);
  });

  it('ends the line above where the card was raised', () => {
    const asked = { ...run('write', 7, 9), approval: { title: 'write', answer: 'allow_once' } } as ChatItem;
    const turn = { id: 't', seq: 0, initiator: 'user', startedAt: 0, items: [say('ask', 0), run('read', 1, 2), asked], endedAt: 10 } as TranscriptTurn;
    expect(planConversationSegments(turn, false)[1]).toMatchObject({ kind: 'segment', startedAt: 0, endedAt: 7 });
  });
});

describe('a step that is still running when the person speaks', () => {
  it('moves under the message while running, and finished steps stay above', () => {
    expect(lines([say('ask', 0), run('quick', 1, 2), run('slow', 3), say('steer', 10)], true))
      .toEqual(['ask', ['quick'], 'steer', ['slow']]);
  });

  it('stays under the message once finished and after a reload', () => {
    expect(lines([say('ask', 0), run('quick', 1, 2), run('slow', 3, 60), say('steer', 10)], false, 70))
      .toEqual(['ask', ['quick'], 'steer', ['slow']]);
  });

  it('follows to the last of several messages, past work started in between', () => {
    expect(lines([say('ask', 0), run('slow', 1, 60), say('first', 10), run('other', 11, 12), say('second', 20), say('third', 30)], false, 70))
      .toEqual(['ask', 'first', ['other'], 'second', 'third', ['slow']]);
  });

  it('stops at the last message it outlived', () => {
    expect(lines([say('ask', 0), run('slow', 1, 15), say('first', 10), say('second', 20)], false, 30))
      .toEqual(['ask', 'first', ['slow'], 'second']);
  });

  it('keeps each line timed by its own side of the message', () => {
    const turn = { id: 't', seq: 0, initiator: 'user', startedAt: 0, endedAt: 70, items: [say('ask', 0), run('quick', 1, 2), run('slow', 3, 60), say('steer', 10)] } as TranscriptTurn;
    const [, above, , below] = planConversationSegments(turn, false);
    expect(above).toMatchObject({ startedAt: 0, endedAt: 10 });
    expect(below).toMatchObject({ startedAt: 10, endedAt: 70 });
  });

  it('stays where it was in a record without completion times', () => {
    const { completedAt: _completedAt, ...old } = run('slow', 3, 60) as ChatItem & { completedAt: number };
    expect(lines([say('ask', 0), old as ChatItem, say('steer', 10)], false, 70)).toEqual(['ask', ['slow'], 'steer']);
  });

  it('leaves a step that makes a picture where its tile is', () => {
    expect(lines([say('ask', 0), run('draw', 1, undefined, 'image_gen.imagegen'), say('steer', 10)], true))
      .toEqual(['ask', ['draw'], 'steer', []]);
  });
});

describe('a turn that ends with nothing after the message', () => {
  const ended = (kind: 'error' | 'cancelled', items: ChatItem[]) => planConversationSegments(
    { id: 't', seq: 0, initiator: 'user', startedAt: 0, endedAt: 70, outcome: { kind }, items } as TranscriptTurn, false);
  const shape = (blocks: ReturnType<typeof ended>) =>
    blocks.map(block => block.kind === 'input' ? block.item.id : block.items.map(item => item.id));

  it.each(['error', 'cancelled'] as const)('keeps the line that shows it was %s', kind => {
    const blocks = ended(kind, [say('ask', 0), run('quick', 1, 2), say('steer', 10)]);
    expect(shape(blocks)).toEqual(['ask', ['quick'], 'steer', []]);
    expect(blocks.at(-1)).toMatchObject({ startedAt: 10, endedAt: 70 });
  });

  it.each(['error', 'cancelled'] as const)('keeps it when the turn was %s before its first step', kind => {
    expect(shape(ended(kind, [say('ask', 0)]))).toEqual(['ask', []]);
  });

  it('draws no line after a message the turn was stopped to take', () => {
    const blocks = planConversationSegments({ id: 't', seq: 0, initiator: 'user', startedAt: 0, endedAt: 10,
      outcome: { kind: 'cancelled', reason: 'interrupted_for_message' },
      items: [say('ask', 0), run('quick', 1, 2), say('steer', 10)] } as TranscriptTurn, false);
    expect(shape(blocks)).toEqual(['ask', ['quick'], 'steer']);
  });

  it('gives that line the step that was still running', () => {
    expect(shape(ended('cancelled', [say('ask', 0), run('slow', 1, 70), say('steer', 10)])))
      .toEqual(['ask', 'steer', ['slow']]);
  });
});

it('drops a line that every one of its steps left', () => {
  expect(lines([say('ask', 0), run('slow', 1, 60), run('slower', 2, 65), say('steer', 10)], false, 70))
    .toEqual(['ask', 'steer', ['slow', 'slower']]);
});

describe('words that draw a figure', () => {
  const words = (id: string, at: number, text: string) => ({ kind: 'message', seq: at, id, role: 'assistant', text, at }) as ChatItem;
  const page = words('page', 3, 'Progress:\n```html-render\n<p>1/2</p>\n```');

  it('end their line when work follows, so they stay its reply', () => {
    expect(lines([say('ask', 0), run('read', 1, 2), page, run('ask-card', 4, 5), words('done', 6, 'Sent.')], false, 7))
      .toEqual(['ask', ['read', 'page'], ['ask-card', 'done']]);
  });

  it('do not split the line they close', () => {
    expect(lines([say('ask', 0), run('read', 1, 2), page], false, 7)).toEqual(['ask', ['read', 'page']]);
  });

  it('are looked for once in each step, however long the line grows', () => {
    const reads = (steps: number) => {
      let count = 0;
      const items = Array.from({ length: steps }, (_, i) => i % 2
        ? run('tool:' + i, i, i)
        : Object.defineProperty(words('note:' + i, i, ''), 'text', { enumerable: true, get: () => { count++; return 'note'; } }));
      planConversationSegments({ id: 't', seq: 0, initiator: 'user', startedAt: 0, items } as TranscriptTurn, false);
      return count;
    };
    expect(reads(800)).toBeLessThanOrEqual(reads(200) * 5);
  });

  it('leave other words in the line', () => {
    expect(lines([say('ask', 0), words('note', 1, 'Run `html-render` next:\n```ts\n1\n```'), run('read', 2, 3)], false, 7))
      .toEqual(['ask', ['note', 'read']]);
  });
});

it('indexes only folded continuation rows and reads each process line once', () => {
  const origin: TranscriptTurn = { id: 'original', seq: 0, initiator: 'user', startedAt: 0, items: [] };
  const turns = Array.from({ length: 100 }, (_, i): TranscriptTurn => {
    const id = 'wake:' + i;
    return { id, seq: i + 1, initiator: 'agent', startedAt: i + 1, items: [
      { kind: 'compaction', id: id + ':start', compactionId: id, seq: 0, summary: '', status: 'completed', startedAt: 0 },
      ...['first', 'second'].map(key => ({ kind: 'execute-tool-call' as const, id: id + ':' + key, toolCallId: key,
        seq: key === 'first' ? 1 : 2, title: '', status: 'done' as const, held: true as const })),
    ] };
  });
  const joined = joinContinuedTurns([origin, ...turns]);
  expect(joined).toHaveLength(1);
  const read = continuedSteps(joined[0]!)!;
  expect(read(turns.map(turn => turn.items[0]!))).toBeUndefined();
  expect(read([turns[0]!.items[2]!])).toEqual(['wake:0:second']);
  let visits = 0;
  const items = turns.flatMap(turn => turn.items.map(item => ({ ...item, get id() { visits++; return item.id; } })));
  expect(read(items)).toEqual(turns.map(turn => turn.id + ':first'));
  expect(visits).toBeLessThanOrEqual(items.length);
});
