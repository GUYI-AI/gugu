import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordSource } from './contract';
import { createGuguJournalSource } from './sources/gugu-journal';
import { createSessionTimeline } from './timeline';

it('does not give an unidentified journal item the runtime identity of an identified item', async () => {
  const root = await mkdtemp(join(tmpdir(), 'journal-item-ids-'));
  const file = join(root, 'session.jsonl');
  try {
    await writeFile(file, '');
    const source: SessionRecordSource = {
      locator: { harness: 'codex', providerSessionId: 'record', roots: [] },
      async start() {},
      stop() {},
    };
    const journal = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'session', roots: [root] });
    const timeline = await createSessionTimeline(source, { sessionId: 'session', journal });
    try {
      const prompt = { kind: 'message', role: 'user', id: 'prompt', seq: 1, text: 'Inspect' } as const;
      const runtime: TranscriptTurn = {
        id: 'turn', seq: 1, initiator: 'user',
        items: [prompt, { kind: 'message', role: 'assistant', id: 'live-answer', seq: 2, text: 'Answer' }],
      };
      timeline.syncActiveTurn(runtime);
      timeline.syncActiveTurn(null);

      const committed = { ...runtime, outcome: { kind: 'done' }, items: [
        prompt,
        { kind: 'message', role: 'assistant', seq: 2, text: 'Unidentified' },
        { kind: 'message', role: 'assistant', id: 'disk-answer', seq: 3, text: 'Answer' },
      ] };
      await appendFile(file, JSON.stringify({ id: 'turn', at: 10, turn: committed }) + '\n');
      await timeline.catchUp();

      expect(timeline.getSnapshot().turns[0]?.items.map(item => item.id)).toEqual([
        'prompt', undefined, 'live-answer',
      ]);
    } finally {
      timeline.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
