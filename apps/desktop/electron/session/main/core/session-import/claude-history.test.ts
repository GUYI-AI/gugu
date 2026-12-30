import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@main/core/agents/agent-home', () => ({ resolveAgentHomeRoot: vi.fn() }));
vi.mock('@main/core/agents/agent-homes', () => ({ managedAgentHome: vi.fn() }));
vi.mock('@main/app/app-shutdown', () => ({ appShutdownSignal: new AbortController().signal }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
const { bringClaudeRecord } = await import('./claude-history');

const { injectionMode, configRoot } = pluginRegistry.get('claude')!.capabilities.sessionBundle;
const ID = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';

describe('bringClaudeRecord', () => {
  let base: string;
  let person: string;
  let transcript: string;
  let home: NonNullable<ReturnType<typeof resolveAgentHome>>;
  const signal = new AbortController().signal;
  const put = async (path: string, text: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'gugu-claude-history-')));
    person = join(base, 'person', '.claude');
    transcript = join(person, 'projects', '-work-site', `${ID}.jsonl`);
    home = resolveAgentHome({
      providerId: 'claude', injectionMode, configRoot: configRoot!,
      guguHome: join(base, 'gugu'), osHomeDir: join(base, 'person'), sourceEnv: {},
    })!;
    await put(transcript, 'one\ntwo\n');
  });
  afterEach(() => rm(base, { recursive: true, force: true }));

  it("puts the session where Claude Code looks for it, with its own files, and leaves the person's as they were", async () => {
    await put(join(person, 'projects', '-work-site', ID, 'subagents', 'a.jsonl'), 'sub');
    await put(join(person, 'projects', '-work-site', `${OTHER}.jsonl`), 'not asked for');
    const managed = await bringClaudeRecord(transcript, home, signal);
    expect(managed).toBe(join(home.configRoot, 'projects', '-work-site', `${ID}.jsonl`));
    expect(await readFile(managed, 'utf8')).toBe('one\ntwo\n');
    expect(await readFile(join(home.configRoot, 'projects', '-work-site', ID, 'subagents', 'a.jsonl'), 'utf8')).toBe('sub');
    await expect(readFile(join(home.configRoot, 'projects', '-work-site', `${OTHER}.jsonl`))).rejects.toThrow('ENOENT');
    expect(await readFile(transcript, 'utf8')).toBe('one\ntwo\n');
  });

  it('takes what the person added since, and never replaces a copy Gugu went on with', async () => {
    const managed = await bringClaudeRecord(transcript, home, signal);
    await writeFile(transcript, 'one\ntwo\nthree\n');
    await bringClaudeRecord(transcript, home, signal);
    expect(await readFile(managed, 'utf8')).toBe('one\ntwo\nthree\n');
    await writeFile(managed, 'one\ntwo\nthree\nin gugu\n');
    await writeFile(transcript, 'one\ntwo\nthree\nin the terminal\n');
    await bringClaudeRecord(transcript, home, signal);
    expect(await readFile(managed, 'utf8')).toBe('one\ntwo\nthree\nin gugu\n');
  });

  it("leaves a record that is already in Gugu's root alone", async () => {
    const managed = join(home.configRoot, 'projects', '-work-site', `${ID}.jsonl`);
    await put(managed, 'here');
    expect(await bringClaudeRecord(managed, home, signal)).toBe(managed);
  });
});
