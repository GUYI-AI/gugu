import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { SessionRecordSource, TimelineSegment, TimelineTurnStore } from './index';
import { createSessionTimeline } from './index';
import { createClaudeJsonlSource } from './sources/claude-jsonl';

const SESSION_ID = 'f1b2c3d4-0000-4000-8000-0000000000a1';
const START = Date.UTC(2026, 5, 18, 7, 0, 0);
const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (disposers.length > 0) await disposers.pop()?.(); });

/** `turns` prompts and replies, then the person rewinds to before the last prompt and asks again. */
function rewoundRecord(turns: number): string {
  const lines: object[] = [];
  let parent: string | null = null;
  let beforeLast: string | null = null;
  const at = (n: number) => new Date(START + n * 60_000).toISOString();
  const turn = (n: number, text: string) => {
    const user = `u-${n}-${text.length}`;
    const reply = `a-${n}-${text.length}`;
    lines.push({ type: 'user', uuid: user, parentUuid: parent, sessionId: SESSION_ID, timestamp: at(n), isSidechain: false,
      message: { role: 'user', content: text } });
    lines.push({ type: 'assistant', uuid: reply, parentUuid: user, sessionId: SESSION_ID, timestamp: at(n), isSidechain: false,
      message: { id: `msg-${reply}`, role: 'assistant', type: 'message', model: 'm', content: [{ type: 'text', text: `answer ${text}` }], stop_reason: 'end_turn' } });
    parent = reply;
  };
  for (let n = 0; n < turns; n += 1) {
    if (n === turns - 1) beforeLast = parent;
    turn(n, `question ${n}`);
  }
  parent = beforeLast;
  turn(turns, `asked again`);
  return lines.map(line => JSON.stringify(line)).join('\n') + '\n';
}

// A Claude record holding a rewind: a new source, knowing no fork yet, finds it in its first read, says it started over
// (`readWhole`'s second pass) and reads again. Folding such a record again (`refold`) must end.
it('folds a rewound Claude record again once after a reset, not forever', async () => {
  const root = await mkdtemp(join(tmpdir(), 'refold-own-reset-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '-work-repo'), { recursive: true });
  await writeFile(join(root, '-work-repo', `${SESSION_ID}.jsonl`), rewoundRecord(150));
  const generations = new Set<string>();
  const segments = new Map<string, string>();
  const store: TimelineTurnStore = {
    async write(generation, segment, data) { generations.add(generation); segments.set(`${generation}/${segment}`, JSON.stringify(data)); },
    async read(generation, segment) { return JSON.parse(segments.get(`${generation}/${segment}`)!) as TimelineSegment; },
  };
  let opened = 0;
  let sink!: Parameters<SessionRecordSource['start']>[0];
  const record = (): SessionRecordSource => {
    opened += 1;
    const inner = createClaudeJsonlSource({ harness: 'claude', providerSessionId: SESSION_ID, roots: [root] });
    const start = inner.start.bind(inner);
    inner.start = (events, resume) => { sink = events; return start(events, resume); };
    return inner;
  };
  let n = 0;
  const timeline = await createSessionTimeline(record(), {
    sessionId: 'rewound', newEpoch: () => `e${n++}`, turnStore: store, onError: () => {},
    reopen: () => ({ source: record(), journal: null }),
  });
  disposers.push(() => timeline.dispose());
  await timeline.catchUp();
  expect(generations.size).toBeGreaterThan(0);
  const before = opened;
  sink.onReset('source_replaced');
  await new Promise(resolve => setTimeout(resolve, 1500));
  expect(opened - before).toBe(1);
  const texts = (await timeline.getSnapshot()).turns.flatMap(turn => turn.items.flatMap(item => 'text' in item ? [item.text] : []));
  expect(texts.at(-1)).toBe('answer asked again');
  expect(texts).not.toContain('question 149');
});
