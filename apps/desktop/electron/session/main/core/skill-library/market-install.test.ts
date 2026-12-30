import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readHarnessSkills } from '../agents/skill-dirs';
import { fetchMarketFiles, marketFolderName, marketSkillName, publishMarketSkill, removeMarketSkill } from './market-install';
import { importGroupOf } from './plan';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function tmp() {
  const root = await fs.mkdtemp(join(tmpdir(), 'skill-market-'));
  roots.push(root);
  return root;
}
const file = (path: string, text: string) => ({ path, base64: Buffer.from(text).toString('base64') });
const skillMd = (front: string) => file('SKILL.md', `---\n${front}\n---\n\n# Body\n`);
const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

it('reads the name a fetched skill gives itself, folded descriptions and quotes included', () => {
  expect(marketSkillName([skillMd('name: "vercel-react-best-practices"\ndescription: >-\n  React rules\n  from Vercel')])).toBe('vercel-react-best-practices');
  expect(() => marketSkillName([skillMd('description: no name')])).toThrow(/skill-market:missing/);
  expect(() => marketSkillName([file('README.md', 'x')])).toThrow(/skill-market:missing/);
  expect(marketFolderName(' ../a:b ')).toBe('-a-b');
});

it('publishes a market skill in its folder, replaces it on update, and removes the link and its hidden copy', async () => {
  const root = await tmp();
  const target = join(root, 'pdf');
  await publishMarketSkill(target, [skillMd('name: pdf\ndescription: PDF tools'), file('scripts/fill.py', 'print(1)')]);
  expect(readHarnessSkills(root, [])).toEqual([{ name: 'pdf', description: 'PDF tools', dir: target }]);
  expect(await fs.readFile(join(target, 'scripts/fill.py'), 'utf8')).toBe('print(1)');
  await publishMarketSkill(target, [skillMd('name: pdf\ndescription: PDF tools, v2')]);
  expect(readHarnessSkills(root, [])[0]!.description).toBe('PDF tools, v2');
  const real = await fs.realpath(target);
  await removeMarketSkill(root, target, real);
  expect(await fs.readdir(root)).toEqual([]);
  await expect(removeMarketSkill(root, join(root, '..', 'elsewhere'), real)).rejects.toThrow(/Refusing to delete outside/);
});

it('keeps the installed skill when an update fails part way, and removes under a root reached through a link', async () => {
  const root = await tmp();
  const target = join(root, 'pdf');
  await publishMarketSkill(target, [skillMd('name: pdf\ndescription: v1')]);
  await expect(publishMarketSkill(target, [skillMd('name: pdf\ndescription: v2'), file('../escape.txt', 'x')])).rejects.toThrow(/Unsafe path/);
  expect(readHarnessSkills(root, [])).toEqual([{ name: 'pdf', description: 'v1', dir: target }]);
  const linked = join(await tmp(), 'home');
  await fs.symlink(root, linked);
  await removeMarketSkill(linked, join(linked, 'pdf'), await fs.realpath(target));
  expect(await fs.readdir(root)).toEqual([]);
});

it('refuses a path outside the skill folder and a folder that is not a skill, leaving nothing behind', async () => {
  const root = await tmp();
  await expect(publishMarketSkill(join(root, 'bad'), [skillMd('name: bad\ndescription: d'), file('../escape.txt', 'x')])).rejects.toThrow(/Unsafe path/);
  await expect(publishMarketSkill(join(root, 'nodesc'), [skillMd('name: nodesc')])).rejects.toThrow(/skill-market:missing/);
  expect((await fs.readdir(root)).filter((name) => !name.startsWith('.'))).toEqual([]);
  expect(await fs.readdir(join(root, '..', 'escape.txt')).catch(() => 'absent')).toBe('absent');
});

it('says which failure the market gave, with its kind leading the message', async () => {
  process.env.GUGU_SUPABASE_URL ??= 'https://backend.invalid';
  await expect(fetchMarketFiles('o/r/s', 'a'.repeat(40), answer({ error: 'missing' }, 404))).rejects.toThrow(/^skill-market:missing/);
  await expect(fetchMarketFiles('o/r/s', 'a'.repeat(40), answer({ error: 'too_large' }, 413))).rejects.toThrow(/^skill-market:too_large/);
  await expect(fetchMarketFiles('o/r/s', 'a'.repeat(40), answer({ error: 'upstream' }, 502))).rejects.toThrow(/^skill-market:offline/);
  await expect(fetchMarketFiles('o/r/s', 'a'.repeat(40), async () => { throw new Error('ECONNRESET'); })).rejects.toThrow(/^skill-market:offline/);
  const got = { commit: 'c', dir: 'skills/s', files: [skillMd('name: s\ndescription: d')] };
  expect(await fetchMarketFiles('o/r/s', 'a'.repeat(40), answer(got))).toEqual(got);
});

it('lists market skills in the main list with their own switch, not as an Imported source', () => {
  expect(importGroupOf({ kind: 'market', id: 'o/r/s', repo: 'o/r', commit: 'c' })).toBeUndefined();
});
