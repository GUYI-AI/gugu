import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ home: '', recorded: [] as { dir: string; from: string; path: string }[] }));
vi.mock('node:os', async (original) => ({ ...await original<typeof import('node:os')>(), homedir: () => state.home }));
vi.mock('../skill-library/service', () => ({
  skillLibraryService: { recordImported: async (rows: typeof state.recorded) => { state.recorded.push(...rows); } },
}));

const { importOutside, scanOutsideImport } = await import('./outside-import');
const { readHarnessSkills } = await import('../agents/skill-dirs');
const readSkillFolders = (dir: string) => readHarnessSkills(dir, []);

const signal = new AbortController().signal;
let previousGuguHome: string | undefined;
beforeEach(async () => {
  state.home = await fs.mkdtemp(join(tmpdir(), 'outside-import-'));
  state.recorded = [];
  previousGuguHome = process.env.GUGU_HOME;
  process.env.GUGU_HOME = join(state.home, '.gugu');
});
afterEach(async () => {
  if (previousGuguHome === undefined) delete process.env.GUGU_HOME; else process.env.GUGU_HOME = previousGuguHome;
  await fs.chmod(join(state.home, '.workbuddy', 'skills'), 0o700).catch(() => {});
  await fs.rm(state.home, { recursive: true, force: true });
});

async function write(path: string, text: string) {
  await fs.mkdir(join(path, '..'), { recursive: true });
  await fs.writeFile(path, text);
}
const selectionOf = (scan: Awaited<ReturnType<typeof scanOutsideImport>>) =>
  scan.items.filter((item) => item.status === 'ready').map((item) => ({ localSourceId: item.localSourceId, fingerprint: item.fingerprint! }));
const library = () => join(state.home, '.gugu', 'skill-library', 'imported');

it('copies WorkBuddy skills into the skill library under WorkBuddy, with their source folder, once', async () => {
  const wb = join(state.home, '.workbuddy');
  await write(join(wb, 'skills', 'weekly-report', 'SKILL.md'), '---\nname: Weekly report\ndescription: Write the weekly report\n---\nCollect, then write.\n');
  await write(join(wb, 'skills', 'weekly-report', 'scripts', 'collect.sh'), 'echo collect\n');
  await write(join(wb, 'skills', 'plain', 'SKILL.md'), '# Tidy the inbox\n\nArchive what is done.\n');
  await write(join(wb, 'plugins', 'marketplaces', 'my-experts', '.codebuddy-plugin', 'marketplace.json'), JSON.stringify({ plugins: [{ name: 'analyst' }] }));
  await write(join(wb, 'plugins', 'marketplaces', 'my-experts', 'plugins', 'analyst', '.codebuddy-plugin', 'plugin.json'), JSON.stringify({ skills: ['skills/charts', '../../../../escape'] }));
  await write(join(wb, 'plugins', 'marketplaces', 'my-experts', 'plugins', 'analyst', 'skills', 'charts', 'SKILL.md'), '---\nname: Charts\ndescription: Draw charts\n---\nUse a bar chart.\n');

  const scan = await scanOutsideImport('workbuddy', 'skills');
  expect(scan.items.map((item) => [item.name, item.status])).toEqual([['plain', 'ready'], ['Weekly report', 'ready'], ['Charts', 'ready']]);
  const result = await importOutside('workbuddy', 'skills', selectionOf(scan), signal);
  expect(result.items.map((item) => item.status)).toEqual(['imported', 'imported', 'imported']);

  // The library's own reader lists them, the whole folder came along, and a SKILL.md without a description got one.
  const listed = readSkillFolders(library()).map((skill) => [skill.name, skill.description]);
  expect(listed).toEqual(expect.arrayContaining([['Weekly report', 'Write the weekly report'], ['plain', 'Tidy the inbox'], ['Charts', 'Draw charts']]));
  const report = state.recorded.find((row) => row.path === join(wb, 'skills', 'weekly-report'))!;
  expect(report.from).toBe('workbuddy');
  expect(await fs.readFile(join(report.dir, 'scripts', 'collect.sh'), 'utf8')).toBe('echo collect\n');

  const again = await scanOutsideImport('workbuddy', 'skills');
  expect(again.count).toBe(0);
  expect(again.items.every((item) => item.status === 'existing')).toBe(true);
});

it('writes a WorkBuddy reconnect guide with names and safe addresses only', async () => {
  await write(join(state.home, '.workbuddy', 'mcp.json'), JSON.stringify({ mcpServers: {
    linear: { url: 'https://mcp.linear.app/mcp?api_key=abc123', headers: { Authorization: 'Bearer real-secret-value' } },
    files: { command: 'npx', args: ['-y', 'files-server', '--token', 'cli-secret'], env: { FILES_TOKEN: 'env-secret' } },
  } }));
  const scan = await scanOutsideImport('workbuddy', 'connectors');
  expect(scan.items.map((item) => [item.name, item.status])).toEqual([['linear', 'ready'], ['files', 'ready']]);
  await importOutside('workbuddy', 'connectors', selectionOf(scan), signal);

  const guide = await fs.readFile(join(state.home, 'Downloads', 'WorkBuddy connectors to reconnect.md'), 'utf8');
  expect(guide).toContain('- **linear**: MCP server https://mcp.linear.app/mcp. To fill in again: header Authorization');
  expect(guide).toContain('- **files**: local MCP server (set up its command again). To fill in again: env FILES_TOKEN');
  for (const secret of ['abc123', 'real-secret-value', 'cli-secret', 'env-secret', 'npx', 'files-server']) expect(guide).not.toContain(secret);
  expect((await scanOutsideImport('workbuddy', 'connectors')).items.map((item) => item.status)).toEqual(['existing', 'existing']);
});

it('imports Grok Bot skills from the export in Downloads and says which export it refused', async () => {
  const downloads = join(state.home, 'Downloads');
  await write(join(downloads, 'grok-bot-export-desk.json'), JSON.stringify({ format: 'grok-bot-export', version: 1, bots: [{
    name: 'Desk',
    skills: [{ name: 'Morning brief', description: 'Brief me each morning', instructions: '1. Read mail.\n2. Summarize.' }],
    apps: [{ name: 'Gmail', mcp_url: '' }, { name: 'Linear', mcp_url: 'https://mcp.linear.app/mcp' }],
  }] }));
  await write(join(downloads, 'grok-bot-export-leaky.json'), JSON.stringify({ bots: [{ name: 'Leaky', apps: [{ name: 'X', api_key: 'k' }] }] }));

  const skills = await scanOutsideImport('grok-bot', 'skills');
  expect(skills.items.map((item) => [item.name, item.status, item.reason])).toEqual([
    ['Morning brief', 'ready', undefined],
    ['grok-bot-export-leaky.json', 'skipped', 'grok-export-credentials:grok-bot-export-leaky.json'],
  ]);
  await importOutside('grok-bot', 'skills', selectionOf(skills), signal);
  expect(state.recorded).toEqual([expect.objectContaining({ from: 'grok-bot', path: join(downloads, 'grok-bot-export-desk.json') })]);
  expect(readSkillFolders(library()).map((skill) => [skill.name, skill.description])).toEqual([['Morning brief', 'Brief me each morning']]);

  const connectors = await scanOutsideImport('grok-bot', 'connectors');
  expect(connectors.items.filter((item) => item.status === 'ready').map((item) => item.name)).toEqual(['Desk / Gmail', 'Desk / Linear']);
  await importOutside('grok-bot', 'connectors', selectionOf(connectors), signal);
  expect(await fs.readFile(join(downloads, 'Grok Bot connectors to reconnect.md'), 'utf8')).toContain('## Desk\n\n- **Gmail**: connected app\n- **Linear**: MCP server https://mcp.linear.app/mcp');
});

it('reads only the WorkBuddy account used last when an earlier one is still on disk', async () => {
  // The account used last sorts first, so name order alone cannot pick it.
  const current = join(state.home, '.workbuddy', 'user-1-a');
  const signedOut = join(state.home, '.workbuddy', 'user-2-b');
  await write(join(current, 'skills', 'new', 'SKILL.md'), '---\nname: New\ndescription: n\n---\nnew\n');
  await write(join(signedOut, 'skills', 'old', 'SKILL.md'), '---\nname: Old\ndescription: o\n---\nold\n');
  const touch = async (account: string, skill: string, seconds: number) => {
    for (const path of [account, join(account, 'skills'), join(account, 'skills', skill), join(account, 'skills', skill, 'SKILL.md')]) {
      await fs.utimes(path, seconds, seconds);
    }
  };
  await touch(current, 'new', 1_800_000_000);
  await touch(signedOut, 'old', 1_700_000_000);

  const scan = await scanOutsideImport('workbuddy', 'skills');
  expect(scan.items.map((item) => [item.name, item.status, item.reason])).toEqual([['New', 'ready', undefined]]);
});

it('reads the WorkBuddy account used last even when only another account changed its skills', async () => {
  // Set up in one account, add a skill in another, then go back to the first only to chat.
  const chatted = join(state.home, '.workbuddy', 'user-2-b');
  const configured = join(state.home, '.workbuddy', 'user-1-a');
  await write(join(chatted, 'skills', 'chat', 'SKILL.md'), '---\nname: Chat\ndescription: c\n---\nchat\n');
  await write(join(chatted, 'history.db'), 'chat');
  await write(join(configured, 'skills', 'setup', 'SKILL.md'), '---\nname: Setup\ndescription: s\n---\nsetup\n');
  const touch = async (paths: string[], seconds: number) => { for (const path of paths) await fs.utimes(path, seconds, seconds); };
  const tree = (account: string, skill: string) => [join(account, 'skills', skill, 'SKILL.md'), join(account, 'skills', skill), join(account, 'skills'), account];
  await touch(tree(chatted, 'chat'), 1_700_000_000);
  await touch(tree(configured, 'setup'), 1_800_000_000);
  await touch([join(chatted, 'history.db')], 1_900_000_000);

  const scan = await scanOutsideImport('workbuddy', 'skills');
  expect(scan.items.map((item) => [item.name, item.status, item.reason])).toEqual([['Chat', 'ready', undefined]]);
});

it('counts only the WorkBuddy account folder itself when it holds more entries than a scan stats', async () => {
  // 501 entries directly in the chatted account: its newest file is not looked at, only the folder's own time.
  const chatted = join(state.home, '.workbuddy', 'user-2-b');
  const configured = join(state.home, '.workbuddy', 'user-1-a');
  await write(join(chatted, 'skills', 'chat', 'SKILL.md'), '---\nname: Chat\ndescription: c\n---\nchat\n');
  for (let i = 0; i < 500; i++) await write(join(chatted, `cache-${i}`), 'x');
  await write(join(configured, 'skills', 'setup', 'SKILL.md'), '---\nname: Setup\ndescription: s\n---\nsetup\n');
  const touch = async (paths: string[], seconds: number) => { for (const path of paths) await fs.utimes(path, seconds, seconds); };
  await touch([...Array.from({ length: 500 }, (_, i) => join(chatted, `cache-${i}`)), join(chatted, 'skills', 'chat', 'SKILL.md'), join(chatted, 'skills', 'chat'), join(chatted, 'skills'), chatted], 1_700_000_000);
  await touch([join(configured, 'skills', 'setup', 'SKILL.md'), join(configured, 'skills', 'setup'), join(configured, 'skills'), configured], 1_800_000_000);
  await touch([join(chatted, 'cache-0')], 1_900_000_000);

  const scan = await scanOutsideImport('workbuddy', 'skills');
  expect(scan.items.map((item) => [item.name, item.status, item.reason])).toEqual([['Setup', 'ready', undefined]]);
});

it('says no permission when an account folder cannot be read, instead of importing the other account', async () => {
  if (process.getuid?.() === 0) return; // root reads through any mode
  const unreadable = join(state.home, '.workbuddy', 'user-1-a', 'skills');
  await write(join(unreadable, 'new', 'SKILL.md'), '---\nname: New\ndescription: n\n---\nnew\n');
  await write(join(state.home, '.workbuddy', 'user-2-b', 'skills', 'old', 'SKILL.md'), '---\nname: Old\ndescription: o\n---\nold\n');
  await fs.chmod(unreadable, 0o000);
  try {
    await expect(scanOutsideImport('workbuddy', 'skills')).rejects.toThrow('import-permission-denied:skills');
  } finally {
    await fs.chmod(unreadable, 0o700);
  }
});

it('says a source is absent and reports no permission instead of nothing', async () => {
  expect(await scanOutsideImport('workbuddy', 'skills')).toEqual({ count: 0, items: [], absent: true });
  expect(await scanOutsideImport('grok-bot', 'skills')).toEqual({ count: 0, items: [], absent: true });

  if (process.getuid?.() === 0) return; // root reads through any mode
  await write(join(state.home, '.workbuddy', 'skills', 'x', 'SKILL.md'), '# x\n');
  await fs.chmod(join(state.home, '.workbuddy', 'skills'), 0o000);
  await expect(scanOutsideImport('workbuddy', 'skills')).rejects.toThrow('import-permission-denied:skills');
});

it('refuses a selection that no longer matches the scan', async () => {
  await write(join(state.home, '.workbuddy', 'skills', 'a', 'SKILL.md'), '---\nname: A\ndescription: a\n---\nfirst\n');
  const [item] = (await scanOutsideImport('workbuddy', 'skills')).items;
  await write(join(state.home, '.workbuddy', 'skills', 'a', 'SKILL.md'), '---\nname: A\ndescription: a\n---\nchanged\n');
  const result = await importOutside('workbuddy', 'skills', [{ localSourceId: item!.localSourceId, fingerprint: item!.fingerprint! }], signal);
  expect(result.items.map((one) => [one.status, one.reason])).toEqual([['conflict', 'source-changed']]);
  expect(state.recorded).toEqual([]);
});
