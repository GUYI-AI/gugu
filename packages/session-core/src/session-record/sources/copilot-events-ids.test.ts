import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { RecordEntry } from '../contract';
import { createCopilotEventsSource } from './copilot-events';

const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.();
});

// The shape @github/copilot 1.0.117 writes for one prompt over ACP (raw probe, ids shortened): the user message and
// the agent's reply each carry the agent's own `messageId`; the reply names the prompt it answers.
const events = [
  { type: 'user.message', id: 'evt-user-1', timestamp: '2026-12-01T02:21:26.000Z',
    data: { content: 'say pong', messageId: 'user-msg-1', interactionId: 'int-1', turnId: '0' } },
  { type: 'assistant.turn_start', id: 'evt-start-1', timestamp: '2026-12-01T02:21:26.100Z', data: { turnId: '0', interactionId: 'int-1' } },
  { type: 'assistant.message', id: 'evt-reply-1', timestamp: '2026-12-01T02:21:27.000Z',
    data: { messageId: 'agent-msg-1', originatingMessageId: 'user-msg-1', content: 'pong', reasoningText: 'easy', interactionId: 'int-1', turnId: '0' } },
  { type: 'assistant.turn_end', id: 'evt-end-1', timestamp: '2026-12-01T02:21:27.100Z', data: { turnId: '0' } },
];

async function read(lines: readonly unknown[]): Promise<RecordEntry[]> {
  const root = await mkdtemp(join(tmpdir(), 'copilot-record-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'ses-1'));
  await writeFile(join(root, 'ses-1', 'events.jsonl'), lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  const source = createCopilotEventsSource({ harness: 'copilot', providerSessionId: 'ses-1', roots: [root] });
  disposers.push(() => source.stop());
  const entries: RecordEntry[] = [];
  await source.start({ onEntries: batch => entries.push(...batch), onReset: () => {} });
  return entries;
}

describe('copilot events.jsonl record source', () => {
  it("numbers the agent's reply by the id its ACP agent_message_chunk carries live", async () => {
    const ids = (await read(events)).flatMap(entry => entry.event && (entry.event.kind === 'message' || entry.event.kind === 'thinking')
      ? [[entry.event.kind === 'message' ? entry.event.role : 'thinking', entry.event.messageId]] : []);
    expect(ids).toEqual([['user', 'copilot:evt-user-1#0'], ['thinking', 'agent-msg-1'], ['assistant', 'agent-msg-1']]);
  });
});
