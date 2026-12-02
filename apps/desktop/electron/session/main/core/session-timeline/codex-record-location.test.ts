import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createSessionRecordSource, createSessionTimeline } from '@gugu/session-core/session-record';
import { locateSessionRecord } from './locate';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

// Sanitized real two-turn rollouts: retain native item IDs and boundaries; remove instructions and local paths.
it.each(['0172', '0173'])('reads the reported rollout after a live prefix is withdrawn (Codex %s)', async version => {
  const root = await mkdtemp(join(tmpdir(), 'codex-location-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL(`./__fixtures__/codex-${version}-directory-mismatch.jsonl`, import.meta.url), 'utf8');
  const records = bytes.trim().split('\n').map(line => JSON.parse(line));
  const providerSessionId = records[0].payload.id;
  const path = join(root, `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`);
  await writeFile(path, bytes);
  const location = locateSessionRecord({ provider: 'codex', providerSessionId,
    recordPath: path, env: { CODEX_HOME: join(root, 'unrelated-main-process-home') }, homeDir: root });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  cleanups.push(() => source.stop());
  const timeline = await createSessionTimeline(source, { sessionId: 'directory-mismatch' });
  cleanups.push(() => timeline.dispose());
  timeline.syncActiveTurn({ id: 'live', seq: 0, initiator: 'user', items: [
    { kind: 'message', role: 'assistant', id: 'live:message:prefix', seq: 0, text: 'LATEST' },
  ] });
  timeline.syncActiveTurn(null);
  await timeline.catchUp();
  const messages = timeline.getSnapshot().turns.flatMap(turn => turn.items)
    .filter(item => item.kind === 'message' && item.role === 'assistant').map(item => item.text);
  expect(messages).toContain('LATEST0316-R1 完成');
  expect(messages).toContain('LATEST0316-R2 真排队完成');
});
