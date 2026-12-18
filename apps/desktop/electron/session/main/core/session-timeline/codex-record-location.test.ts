import { zstdCompressSync } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createSessionRecordSource, createSessionTimeline } from '@gugu/session-core/session-record';
import { locateSessionRecord } from './locate';
import { resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { pluginRegistry } from '@gugu/session-plugins/agents';

const requireNativeHomeRoot = () => pluginRegistry.get('codex')!.capabilities.sessionBundle!.configRoot!;

// Codex's default root hangs off the account's profile folder on Windows (`harnessOsHome`, via `os.userInfo()`): keep it
// on a fixture folder so no run reads the real user's ~/.codex.
const profile = vi.hoisted(() => ({
  unavailable: false,
  dir: '',
  error: new Error('no profile folder for this account'),
}));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  const userInfo = (() => {
    if (profile.unavailable) throw profile.error;
    return { ...os.userInfo(), homedir: profile.dir || `${os.tmpdir()}/gugu-test-no-profile` };
  }) as unknown as typeof os.userInfo;
  return { ...os, default: { ...os, userInfo }, userInfo };
});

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
  const messages = (await timeline.getSnapshot()).turns.flatMap(turn => turn.items)
    .flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []);
  expect(messages).toContain('LATEST0316-R1 完成');
  expect(messages).toContain('LATEST0316-R2 真排队完成');
});

it.each([['0172', false], ['0173', false], ['0172', true], ['0173', true]])('cold reads unreported Codex %s history without resuming it (compressed=%s)', async (version, compressed) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-legacy-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL(`./__fixtures__/codex-${version}-directory-mismatch.jsonl`, import.meta.url));
  const providerSessionId = JSON.parse(bytes.toString().split('\n')[0]).payload.id;
  const dir = join(root, '.codex', 'sessions', '2026', '12', '03');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl${compressed ? '.zst' : ''}`), compressed ? zstdCompressSync(bytes) : bytes);
  profile.dir = root;
  cleanups.push(() => { profile.dir = ''; });
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, env: {}, homeDir: root });
  if (!location.supported) throw new Error(location.reason);
  expect(location.locator.recordPath).toBeUndefined();
  const timeline = await createSessionTimeline(createSessionRecordSource(location.locator, { readMode: 'snapshot' }), { sessionId: 'legacy-cold' });
  cleanups.push(() => timeline.dispose());
  const messages = (await timeline.getSnapshot()).turns.flatMap(turn => turn.items)
    .flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []);
  expect(messages).toEqual(['LATEST0316-R1 完成', 'LATEST0316-R2 真排队完成']);
});

it.each(['managed', 'fallback'])('preserves an unreported session lookup in the %s native root', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'codex-legacy-roots-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL('./__fixtures__/codex-0173-directory-mismatch.jsonl', import.meta.url), 'utf8');
  const providerSessionId = JSON.parse(bytes.split('\n')[0]).payload.id;
  const configRoot = join(root, kind);
  await mkdir(join(configRoot, 'sessions'), { recursive: true });
  await writeFile(join(configRoot, 'sessions', `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`), bytes);
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, env: {}, homeDir: root,
    ...(kind === 'managed' ? { managedConfigRoot: configRoot, managedOnly: true } : { fallbackConfigRoots: [configRoot] }) });
  if (!location.supported) throw new Error(location.reason);
  const timeline = await createSessionTimeline(createSessionRecordSource(location.locator, { readMode: 'snapshot' }), { sessionId: 'legacy-roots' });
  cleanups.push(() => timeline.dispose());
  expect((await timeline.getSnapshot()).turns).toHaveLength(2);
});

it('retains the original not-found error when an unreported record cannot be located', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-legacy-missing-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const location = locateSessionRecord({ provider: 'codex', providerSessionId: 'old-missing', env: {}, homeDir: root });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  cleanups.push(() => source.stop());
  await expect(createSessionTimeline(source, { sessionId: 'legacy-missing' })).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
});

it('reports a missing native file instead of reading a different copy from the desktop environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-missing-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL('./__fixtures__/codex-0173-directory-mismatch.jsonl', import.meta.url), 'utf8');
  const providerSessionId = JSON.parse(bytes.split('\n')[0]).payload.id;
  // An otherwise readable copy exists, but the native receipt points somewhere else.
  await mkdir(join(root, 'sessions'), { recursive: true });
  await writeFile(join(root, 'sessions', `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`), bytes);
  const recordPath = join(root, 'gone', `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`);
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, recordPath, env: { CODEX_HOME: root } });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  cleanups.push(() => source.stop());
  await expect(createSessionTimeline(source, { sessionId: 'gone' })).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
});

it.each(['0172', '0173'])('follows a new segment across date directories in the reported store (Codex %s)', async version => {
  const root = await mkdtemp(join(tmpdir(), 'codex-reported-segment-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL(`./__fixtures__/codex-${version}-directory-mismatch.jsonl`, import.meta.url), 'utf8');
  const providerSessionId = JSON.parse(bytes.split('\n')[0]).payload.id;
  const store = join(root, 'native', 'sessions'), other = join(root, 'other', 'sessions');
  const initial = join(store, '2026', '12', '03'), continued = join(store, '2026', '12', '04');
  await mkdir(initial, { recursive: true }); await mkdir(continued, { recursive: true }); await mkdir(other, { recursive: true });
  const recordPath = join(initial, `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`);
  await writeFile(recordPath, bytes.split('\n')[0] + '\n');
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, recordPath, env: { CODEX_HOME: join(root, 'other') }, homeDir: root });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator);
  const timeline = await createSessionTimeline(source, { sessionId: 'reported-segment' });
  cleanups.push(() => timeline.dispose());
  const next = join(continued, `rollout-2026-12-04T00-00-00-${providerSessionId}_segment.jsonl`);
  await writeFile(next, bytes);
  await writeFile(join(other, `rollout-2026-12-05T00-00-00-${providerSessionId}_newer.jsonl`), bytes.replaceAll('LATEST0316', 'WRONG_STORE'));
  await timeline.catchUp();
  expect(await source.recordPath?.()).toBe(next);
  expect((await timeline.getSnapshot()).turns.flatMap(turn => turn.items).flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []))
    .toEqual(['LATEST0316-R1 完成', 'LATEST0316-R2 真排队完成']);
});

it.each(['0172', '0173'])('snapshot reads a compressed reported rollout without crossing stores (Codex %s)', async version => {
  const root = await mkdtemp(join(tmpdir(), 'codex-reported-compressed-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL(`./__fixtures__/codex-${version}-directory-mismatch.jsonl`, import.meta.url));
  const providerSessionId = JSON.parse(bytes.toString().split('\n')[0]).payload.id;
  const store = join(root, 'native', 'sessions'), other = join(root, 'other', 'sessions');
  await mkdir(store, { recursive: true }); await mkdir(other, { recursive: true });
  const recordPath = join(store, `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`);
  await writeFile(recordPath + '.zst', zstdCompressSync(bytes));
  await writeFile(join(other, `rollout-2026-12-05T00-00-00-${providerSessionId}_newer.jsonl`), bytes.toString().replaceAll('LATEST0316', 'WRONG_STORE'));
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, recordPath, env: { CODEX_HOME: join(root, 'other') }, homeDir: root });
  if (!location.supported) throw new Error(location.reason);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  const timeline = await createSessionTimeline(source, { sessionId: 'reported-compressed' });
  cleanups.push(() => timeline.dispose());
  expect(await source.recordPath?.()).toBe(recordPath + '.zst');
  expect((await timeline.getSnapshot()).turns.flatMap(turn => turn.items).flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []))
    .toEqual(['LATEST0316-R1 完成', 'LATEST0316-R2 真排队完成']);
});

it.each([false, true])('resumes the same Codex file, but rebuilds the old projection (legacy=%s)', async legacy => {
  const root = await mkdtemp(join(tmpdir(), 'codex-resume-location-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL('./__fixtures__/codex-0173-directory-mismatch.jsonl', import.meta.url), 'utf8');
  const providerSessionId = JSON.parse(bytes.split('\n')[0]).payload.id;
  await mkdir(join(root, 'sessions'), { recursive: true });
  const path = join(root, 'sessions', `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`);
  const example = '<oai-mem-citation>synthetic</oai-mem-citation>';
  await writeFile(path, bytes.replaceAll('LATEST0316-R2 真排队完成', 'LATEST0316-R2 真排队完成' + example));
  const input = { provider: 'codex', providerSessionId, env: { CODEX_HOME: root }, homeDir: root };
  const before = locateSessionRecord(input), after = locateSessionRecord({ ...input, recordPath: path });
  if (!before.supported || !after.supported) throw new Error('codex locator unavailable');
  const first = createSessionRecordSource(before.locator);
  cleanups.push(() => first.stop());
  await first.start({ onEntries: () => {}, onReset: () => {} });
  const point = await first.resumePoint?.();
  if (!point) throw new Error('missing Codex resume point');
  // v14 could contain the original reply verbatim. Even on the same inode it must be rebuilt.
  if (legacy) (point.data as { root: { data: { version: number } } }).root.data.version = 14;
  first.stop();
  const resumed = createSessionRecordSource(after.locator);
  cleanups.push(() => resumed.stop());
  const reread: unknown[] = [], resets: unknown[] = [];
  await resumed.start({ onEntries: entries => reread.push(...entries), onReset: reason => { resets.push(reason); } }, point);
  expect(resets).toEqual(legacy ? ['source_replaced'] : []);
  if (!legacy) expect(reread).toEqual([]);
  else {
    expect(reread).toContainEqual(expect.objectContaining({
      event: expect.objectContaining({ kind: 'message', text: 'LATEST0316-R2 真排队完成' }),
    }));
    expect(JSON.stringify(reread)).not.toContain(example);
  }
});

it('reads a reported fork tail with its history_base prefix in a legacy store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-cross-store-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL('./__fixtures__/codex-0173-directory-mismatch.jsonl', import.meta.url), 'utf8');
  const records = bytes.trim().split('\n').map(line => JSON.parse(line));
  const parentId = records[0].payload.id, childId = '01a238ff-0000-7000-8000-000000000001';
  const oldHome = join(root, 'legacy'), nativeHome = join(root, 'reported');
  await mkdir(join(oldHome, 'sessions'), { recursive: true });
  await mkdir(join(nativeHome, 'sessions'), { recursive: true });
  await writeFile(join(oldHome, 'sessions', `rollout-2026-12-03T00-00-00-${parentId}.jsonl`), bytes);
  records[0].payload = { id: childId, forked_from_id: parentId, history_base: { thread_id: parentId,
    end_byte_offset: Buffer.byteLength(bytes), end_ordinal_exclusive: records.length } };
  // New turns/items have distinct native identities; copied IDs would merge the fork into its parent.
  const childBytes = [JSON.stringify(records[0]), ...records.slice(1).map(row => JSON.stringify(row)
    .replaceAll('LATEST0316', 'FORK2075').replaceAll('01a23855-', '01a23955-')
    .replaceAll('01a23856-', '01a23956-').replaceAll('msg_', 'fork_msg_'))].join('\n') + '\n';
  const path = join(nativeHome, 'sessions', `rollout-2026-12-03T00-00-00-${childId}.jsonl`);
  await writeFile(path, childBytes);
  const location = locateSessionRecord({ provider: 'codex', providerSessionId: childId, recordPath: path, env: {}, homeDir: root, fallbackConfigRoots: [oldHome] });
  if (!location.supported) throw new Error(location.reason);
  const timeline = await createSessionTimeline(createSessionRecordSource(location.locator, { readMode: 'snapshot' }), { sessionId: 'fork' });
  cleanups.push(() => timeline.dispose());
  const messages = (await timeline.getSnapshot()).turns.flatMap(turn => turn.items)
    .flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []);
  expect(messages).toEqual(['LATEST0316-R1 完成', 'LATEST0316-R2 真排队完成', 'FORK2075-R1 完成', 'FORK2075-R2 真排队完成']);
});

it('loads a subagent from a legacy store while the parent uses its reported file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-cross-store-child-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const parentId = 'parent-thread', childId = 'child-thread';
  const nativeHome = join(root, 'reported'), oldHome = join(root, 'legacy');
  await mkdir(join(nativeHome, 'sessions'), { recursive: true });
  await mkdir(join(oldHome, 'sessions'), { recursive: true });
  const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: '2026-12-03T00:00:00Z', payload });
  const path = join(nativeHome, 'sessions', `rollout-2026-12-03T00-00-00-${parentId}.jsonl`);
  await writeFile(path, [
    line('event_msg', { type: 'task_started' }),
    line('response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: 'spawn', arguments: JSON.stringify({ task_name: 'audit', message: 'Inspect permissions' }) }),
    line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'spawn', kind: 'started', agent_thread_id: childId, agent_path: '/root/audit' } }),
    line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'done', kind: 'completed', agent_thread_id: childId, agent_path: '/root/audit' } }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'PARENT_RESULT' }] }),
    line('event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n');
  await writeFile(join(oldHome, 'sessions', `rollout-2026-12-03T00-00-00-${childId}.jsonl`), [
    line('event_msg', { type: 'task_started' }),
    line('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: 'CHILD_THOUGHT' }] }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'CHILD_RESULT' }] }),
    line('event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n');
  const location = locateSessionRecord({ provider: 'codex', providerSessionId: parentId, recordPath: path, env: {}, homeDir: root, fallbackConfigRoots: [oldHome] });
  if (!location.supported) throw new Error(location.reason);
  const timeline = await createSessionTimeline(createSessionRecordSource(location.locator, { readMode: 'snapshot' }), { sessionId: 'cross-store-parent' });
  cleanups.push(() => timeline.dispose());
  expect((await timeline.getSnapshot()).turns.flatMap(turn => turn.items).find(item => item.kind === 'spawn-subagent-tool-call'))
    .toMatchObject({ agentStatus: 'completed', outputText: 'CHILD_RESULT', reasoningText: 'CHILD_THOUGHT' });
});

it('reads a two-turn record from Gugu\'s managed root when the person\'s profile folder is unavailable (Windows)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-no-profile-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bytes = await readFile(new URL('./__fixtures__/codex-0173-directory-mismatch.jsonl', import.meta.url));
  const providerSessionId = JSON.parse(bytes.toString().split('\n')[0]).payload.id;
  const managed = join(root, 'gugu', 'agent-homes', 'codex', '.codex');
  const dir = join(managed, 'sessions', '2026', '12', '03');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `rollout-2026-12-03T00-00-00-${providerSessionId}.jsonl`), bytes);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  profile.unavailable = true;
  cleanups.push(() => { profile.unavailable = false; Object.defineProperty(process, 'platform', platform); });
  // The managed root resolves without the profile folder; only reading the person's own root needs it.
  const home = resolveAgentHome({ providerId: 'codex', injectionMode: 'managed-config-root', configRoot: requireNativeHomeRoot(),
    guguHome: join(root, 'gugu'), osHomeDir: join(root, 'moved-userprofile'), sourceEnv: {} })!;
  expect(home.configRoot).toBe(managed);
  expect(() => home.userConfigRoot).toThrow(expect.toSatisfy((error: unknown) =>
    error instanceof Error && error.name === 'WindowsProfileUnavailable' && error.cause === profile.error
    && error.message === 'Could not resolve the Windows account profile'));
  const location = locateSessionRecord({ provider: 'codex', providerSessionId, managedConfigRoot: managed, env: {}, homeDir: join(root, 'moved-userprofile') });
  if (!location.supported) throw new Error(location.reason);
  const timeline = await createSessionTimeline(createSessionRecordSource(location.locator, { readMode: 'snapshot' }), { sessionId: 'no-profile' });
  cleanups.push(() => timeline.dispose());
  const messages = (await timeline.getSnapshot()).turns.flatMap(turn => turn.items)
    .flatMap(item => item.kind === 'message' && item.role === 'assistant' ? [item.text] : []);
  expect(messages).toEqual(['LATEST0316-R1 完成', 'LATEST0316-R2 真排队完成']);
});
