import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createSessionRecordSource, createSessionTimeline } from '@gugu/session-core/session-record';
import { locateSessionRecord } from './locate';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

// Sanitized real two-turn rollouts: retain native item IDs and boundaries; remove instructions and local paths.
it.each([['0172', ''], ['0173', ''], ['0172', '_continuation'], ['0173', '_continuation']])('reads the reported rollout after a live prefix is withdrawn (Codex %s%s)', async (version, segment) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-location-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL(`./__fixtures__/codex-${version}-directory-mismatch.jsonl`, import.meta.url), 'utf8');
  const records = bytes.trim().split('\n').map(line => JSON.parse(line));
  const providerSessionId = records[0].payload.id;
  const path = join(root, `rollout-2026-12-03T00-00-00-${providerSessionId}${segment}.jsonl`);
  await writeFile(path, bytes.split('\n')[0] + '\n');
  const location = locateSessionRecord({ provider: 'codex', providerSessionId,
    recordPath: path, env: { CODEX_HOME: join(root, 'unrelated-main-process-home') }, homeDir: root });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator);
  cleanups.push(() => source.stop());
  const timeline = await createSessionTimeline(source, { sessionId: 'directory-mismatch' });
  cleanups.push(() => timeline.dispose());
  timeline.syncActiveTurn({ id: 'live', seq: 0, initiator: 'user', items: [
    { kind: 'message', role: 'assistant', id: 'live:message:prefix', seq: 0, text: 'LATEST' },
  ] });
  await writeFile(path, bytes);
  timeline.syncActiveTurn(null);
  await timeline.catchUp();
  const messages = timeline.getSnapshot().turns.flatMap(turn => turn.items)
    .flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []);
  expect(messages).toContain('LATEST0316-R1 完成');
  expect(messages).toContain('LATEST0316-R2 真排队完成');
});

it('does not infer an old session location from the desktop environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-unreported-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const location = locateSessionRecord({ provider: 'codex', providerSessionId: 'unreported-thread', env: { CODEX_HOME: root } });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  cleanups.push(() => source.stop());
  await expect(createSessionTimeline(source, { sessionId: 'unreported' })).rejects.toMatchObject({
    name: 'CodexRecordLocationUnavailableError',
  });
});

it('reports a missing native file instead of reading a different copy from the desktop environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-missing-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL('./__fixtures__/codex-0173-directory-mismatch.jsonl', import.meta.url), 'utf8');
  const providerSessionId = JSON.parse(bytes.split('\n')[0]).payload.id;
  // An otherwise readable copy exists, but the native receipt points somewhere else.
  await writeFile(join(root, `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`), bytes);
  const recordPath = join(root, 'gone', `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`);
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, recordPath, env: { CODEX_HOME: root } });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  cleanups.push(() => source.stop());
  await expect(createSessionTimeline(source, { sessionId: 'gone' })).rejects.toMatchObject({ code: 'ENOENT' });
});
