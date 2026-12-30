import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let home = '';
let project = '';
const AGENT = '00000000-0000-4000-8000-0000000000b1';
vi.mock('./agent-home', () => ({ resolveAgentHomeRoot: async () => home }));
// The machine's roster: the agent, its engine and the folder its session works in.
vi.mock('@gugu/core/local/state/agents', () => ({
  listAgents: async () => [{ name: 'A', agent_type: 'claude-code', path: project, gugu_user_id: AGENT, prompt: '', created_at: 0 }],
}));

const { readInstructionFiles, writeInstructionFile } = await import('./instruction-files');

describe('a project\'s instruction files, written back where they are', () => {
  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), 'gugu-instruction-project-'));
    home = await mkdtemp(join(tmpdir(), 'gugu-instruction-home-'));
    await writeFile(join(project, 'CLAUDE.md'), 'Run the tests.\n', { mode: 0o644 });
    await mkdir(join(home, '.claude'));
    await writeFile(join(home, '.claude', 'CLAUDE.md'), 'Be brief.\n');
  });
  afterEach(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  it('writes a project file read at its hash, keeps its mode, and refuses one changed since', async () => {
    const files = await readInstructionFiles(AGENT);
    if (files.state !== 'ready') throw new Error(files.state);
    const { project: [file], global } = files;
    expect({ file: file?.name, text: file?.text, global: global.map(one => one.text) }).toEqual({ file: 'CLAUDE.md', text: 'Run the tests.\n', global: ['Be brief.\n'] });
    const saved = await writeInstructionFile(AGENT, file!.path, 'Run the tests first.\n', file!.rev);
    expect(saved.ok).toBe(true);
    expect(await readFile(file!.path, 'utf8')).toBe('Run the tests first.\n');
    expect((await stat(file!.path)).mode & 0o777).toBe(0o644);
    // Edited from the old text: the file moved on in between.
    expect(await writeInstructionFile(AGENT, file!.path, 'Mine.\n', file!.rev)).toEqual({ ok: false, why: 'conflict' });
    expect(await readFile(file!.path, 'utf8')).toBe('Run the tests first.\n');
  });

  it('refuses any path that is not one of the project\'s instruction files, the engine\'s home ones included', async () => {
    const files = await readInstructionFiles(AGENT);
    const own = files.state === 'ready' ? files.global[0] : undefined;
    await expect(writeInstructionFile(AGENT, own!.path, 'x', own!.rev)).rejects.toThrow(/is not an instruction file/);
    await expect(writeInstructionFile(AGENT, join(project, 'package.json'), 'x', '')).rejects.toThrow(/is not an instruction file/);
  });

  it('an agent this machine does not have has no files here', async () => {
    expect(await readInstructionFiles('00000000-0000-4000-8000-0000000000b2')).toEqual({ state: 'none' });
  });
});
