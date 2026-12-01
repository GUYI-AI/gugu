import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import type { LibrarySkill } from '@shared/skill-library';
import { harnessSkillDirsOf, readHarnessSkills } from '../agents/skill-dirs';
import { planLibrarySkills } from './plan';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function tmp() {
  const root = await fs.mkdtemp(join(tmpdir(), 'skill-library-'));
  roots.push(root);
  return root;
}
async function skill(base: string, folder: string, front = `name: ${folder}\ndescription: Use for ${folder}`) {
  await fs.mkdir(join(base, folder), { recursive: true });
  await fs.writeFile(join(base, folder, 'SKILL.md'), `---\n${front}\n---\nbody\n`);
}
const bundleOf = (id: string) => pluginRegistry.get(id)!.capabilities.sessionBundle;

it('resolves each harness\'s declared skill folders against the root a session of it reads, project first', () => {
  const env = { CLAUDE_CONFIG_DIR: '/gugu/agent-homes/claude/.claude', CODEX_HOME: '/gugu/agent-homes/codex/.codex' };
  expect(harnessSkillDirsOf(bundleOf('claude'), env, { projectDir: '/p', osHome: '/home/u' })).toEqual({
    dirs: [{ dir: '/p/.claude/skills', scope: 'project' }, { dir: '/gugu/agent-homes/claude/.claude/skills', scope: 'config' }],
    builtIn: [],
  });
  expect(harnessSkillDirsOf(bundleOf('codex'), env, { projectDir: '/p', osHome: '/home/u' })).toEqual({
    dirs: [
      { dir: '/p/.agents/skills', scope: 'project' },
      { dir: '/gugu/agent-homes/codex/.codex/skills', scope: 'config' },
      { dir: '/home/u/.agents/skills', scope: 'home' },
    ],
    builtIn: ['/gugu/agent-homes/codex/.codex/skills/.system'],
  });
  // Unmanaged root: the person's own default when the variable is unset.
  expect(harnessSkillDirsOf(bundleOf('claude'), {}, { osHome: '/home/u' }).dirs).toEqual([{ dir: '/home/u/.claude/skills', scope: 'config' }]);
});

it('declares Antigravity\'s four hard-coded roots once, for the descriptor and the slash scan alike', () => {
  expect(harnessSkillDirsOf(bundleOf('antigravity'), { GEMINI_HOME: '/g' }, { projectDir: '/p', osHome: '/home/u' }).dirs.map((row) => row.dir))
    .toEqual(['/p/.agents/skills', '/p/.gemini/skills', '/g/config/skills', '/g/antigravity-cli/skills']);
});

it('reads each skill folder on its own: a broken one is said and left out, built-ins and dot folders are not the person\'s', async () => {
  const root = await tmp();
  await skill(root, 'good');
  await skill(root, 'no-description', 'name: no-description');
  await skill(root, '.hidden');
  await skill(root, 'builtin');
  await fs.symlink(join(root, 'good'), join(root, 'linked'), 'dir');
  const problems: string[] = [];
  const folders = readHarnessSkills(root, [join(root, 'builtin')], (message) => problems.push(message));
  expect(folders.map((one) => one.dir).sort()).toEqual([join(root, 'good'), join(root, 'linked')]);
  expect(folders.find((one) => one.dir === join(root, 'good'))).toEqual({ name: 'good', description: 'Use for good', dir: join(root, 'good') });
  expect(problems).toEqual([expect.stringContaining('no-description')]);
  expect(readHarnessSkills(join(root, 'missing'), [], (message) => problems.push(message))).toEqual([]);
  expect(problems).toHaveLength(1);
});

const row = (name: string, enabled = true, id = `/s/${name}`): LibrarySkill => ({
  id, name, description: name, dir: id, enabled, source: { kind: 'harness', readers: ['claude'], root: '/s', shared: false },
});

it('gives a session every enabled skill its harness does not already read itself, one per name', () => {
  const skills = [row('pdf-fill'), row('off', false), row('mine'), row('pdf-fill', true, '/other/pdf-fill'), row('shared')];
  expect(planLibrarySkills(skills, new Set(['mine'])).map((one) => one.id)).toEqual(['/s/pdf-fill', '/s/shared']);
  // The harness that owns the folder reads it itself: nothing is mounted twice.
  expect(planLibrarySkills(skills, new Set(['pdf-fill', 'mine', 'shared']))).toEqual([]);
});
