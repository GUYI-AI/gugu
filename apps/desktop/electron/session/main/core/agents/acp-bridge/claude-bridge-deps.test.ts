import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Answer = (error: Error | null, stdout: string, stderr: string) => void;
const runs = vi.hoisted(() => [] as Array<{ file: string; answer: (error: Error | null, stdout: string, stderr: string) => void }>);
vi.mock('electron', () => ({ app: { getAppPath: () => '/app' } }));
vi.mock('@gugu/core/local/childProcess', async (original) => ({ ...await original<object>(),
  execFile: (file: string, _args: string[], _options: object, answer: Answer) => { runs.push({ file, answer }); } }));
vi.mock('@gugu/session-core/deps/runtime', async (original) => ({ ...await original<object>(), versionProbeArgs: async (_cli: string, args: string[]) => args }));
vi.mock('@main/core/execution-context/local-execution-context', () => ({ LocalExecutionContext: class {} }));
vi.mock('../plugin-registry', () => ({ getPlugin: () => ({ capabilities: { hostDependency: {} } }) }));

const { realClaudeBridgeDeps } = await import('./claude-bridge-deps');
const ask = (cli: string) => realClaudeBridgeDeps.probeCliVersion(cli, {});
const started = (count: number) => vi.waitFor(() => expect(runs).toHaveLength(count));

let dir: string;
let cli: string;
beforeEach(() => {
  runs.length = 0;
  dir = mkdtempSync(join(tmpdir(), 'claude-version-'));
  cli = join(dir, 'claude');
  writeFileSync(cli, 'one');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('runs the Claude CLI once for everyone who asks its version while it runs, and keeps the answer', async () => {
  const asked = Promise.all([ask(cli), ask(cli), ask(cli)]);
  await started(1);
  runs[0]!.answer(null, '2.1.358 (Claude Code)', '');
  expect(await asked).toEqual(['2.1.358', '2.1.358', '2.1.358']);
  expect(await ask(cli)).toBe('2.1.358');
  expect(runs).toHaveLength(1);
});

it('asks again after a run that failed or timed out', async () => {
  const asked = Promise.allSettled([ask(cli), ask(cli)]);
  await started(1);
  runs[0]!.answer(new Error('timed out'), '', '');
  expect((await asked).map((result) => result.status)).toEqual(['rejected', 'rejected']);
  const again = ask(cli);
  await started(2);
  runs[1]!.answer(null, '2.1.358 (Claude Code)', '');
  expect(await again).toBe('2.1.358');
});

it('asks a newly installed version and another copy for themselves, also while the first is still running', async () => {
  const before = ask(cli);
  await started(1);
  writeFileSync(cli, 'newer');
  utimesSync(cli, new Date(), new Date(Date.now() + 5_000));
  const after = ask(cli);
  await started(2);
  const copy = join(dir, 'other-claude');
  writeFileSync(copy, 'one');
  const other = ask(copy);
  await started(3);
  runs[2]!.answer(null, '2.1.300 (Claude Code)', '');
  runs[1]!.answer(null, '2.1.360 (Claude Code)', '');
  runs[0]!.answer(null, '2.1.358 (Claude Code)', '');
  expect(await Promise.all([before, after, other])).toEqual(['2.1.358', '2.1.360', '2.1.300']);
  expect(await ask(cli)).toBe('2.1.360');
});
