import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { GROK_EXPORT_FORMAT } from '@shared/core/session-import/grok-bot/grok-import';
import { thisMachine } from './grok-bot/setup-machine';
import { grokSlice } from './grok-bot/grok-cache.testing';
import { importAgentFolders, scanAgentFolders } from './agent-folders';
import { grokBotSource, readGrokChats } from './grok-bot';

const scanGrokBot = (category: Parameters<typeof scanAgentFolders>[1], machine: Parameters<typeof scanAgentFolders>[2]) => scanAgentFolders(grokBotSource, category, machine);
const importGrokBot = (category: Parameters<typeof scanAgentFolders>[1], selection: Parameters<typeof importAgentFolders>[2], options: Parameters<typeof importAgentFolders>[3]) => importAgentFolders(grokBotSource, category, selection, options);

const registered = vi.hoisted(() => [] as { directory: string; name: string }[]);
vi.mock('./projects', () => ({
  registerImportedProject: async (directory: string, name: string) => { registered.push({ directory, name }); return { status: 'imported' }; },
}));

const homes: string[] = [];
afterEach(() => { registered.length = 0; for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

const BOT = {
  name: 'Account Health', title: 'Customer success',
  instructions: 'Own the weekly account-health review.',
  memories: ['Churn signal: three weeks without a login'], user_facts: ['Works in America/New_York'],
  skills: [{ name: 'Weekly account health', description: 'Score accounts each week', instructions: '1. Pull usage.\n2. Flag churn.' }],
  routines: [{ name: 'Morning watch list', instruction: 'Run the Weekly account health skill.', trigger: 'schedule',
    schedule_cron: '0 8 * * 1-5', schedule_text: 'Every weekday at 8:00 AM', timezone: 'America/New_York', paused: true }],
  apps: [{ name: 'Linear', mcp_url: 'https://mcp.linear.app/mcp?api_key=abc&team=x' }, { name: 'Gmail', mcp_url: '' }],
};

function machine(files: Record<string, unknown>) {
  const home = mkdtempSync(join(tmpdir(), 'gugu-grok-import-'));
  homes.push(home);
  mkdirSync(join(home, 'Downloads'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(home, 'Downloads', name), typeof body === 'string' ? body : JSON.stringify(body));
  return { ...thisMachine(), home };
}
const exportOf = (...bots: unknown[]) => ({ format: GROK_EXPORT_FORMAT, version: 1, bots });
const chosen = (scan: Awaited<ReturnType<typeof scanGrokBot>>) =>
  scan.items.filter(item => item.status === 'ready').map(item => ({ localSourceId: item.localSourceId, fingerprint: item.fingerprint! }));

it('makes one project folder per Bot, with its instructions and routines, and registers it', async () => {
  const here = machine({ 'grok-bot-export-account-health.json': exportOf(BOT) });
  const scan = await scanGrokBot('projects', here);
  expect(scan.count).toBe(1);
  const result = await importGrokBot('projects', chosen(scan), { machine: here });
  const folder = join(here.home, 'Grok Bots', 'account-health');
  expect(result.items.map(item => item.status)).toEqual(['imported']);
  expect(registered).toEqual([{ directory: folder, name: 'Account Health' }]);
  const agents = readFileSync(join(folder, 'AGENTS.md'), 'utf8');
  expect(agents).toContain('Own the weekly account-health review.');
  expect(agents).toContain('### Morning watch list');
  expect(agents).toContain('- Paused in Grok Bot');
  expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
  expect((await scanGrokBot('projects', here)).items.map(item => item.status)).toEqual(['exists']);
});

it('writes each skill for both skill folders, and never overwrites a file someone changed', async () => {
  const here = machine({ 'grok-bot-export-account-health.json': exportOf(BOT) });
  await importGrokBot('skills', chosen(await scanGrokBot('skills', here)), { machine: here });
  const folder = join(here.home, 'Grok Bots', 'account-health');
  const claude = readFileSync(join(folder, '.claude', 'skills', 'weekly-account-health', 'SKILL.md'), 'utf8');
  expect(claude).toMatch(/^---\nname: weekly-account-health\ndescription: Score accounts each week\n---\n\n1\. Pull usage\./);
  expect(readFileSync(join(folder, '.agents', 'skills', 'weekly-account-health', 'SKILL.md'), 'utf8')).toBe(claude);
  writeFileSync(join(folder, '.claude', 'skills', 'weekly-account-health', 'SKILL.md'), 'edited');
  const again = await scanGrokBot('skills', here);
  expect(again.items.map(item => [item.status, item.reason])).toEqual([['conflict', 'target-differs']]);
  expect(again.count).toBe(0);
});

it('lists the apps to connect again, keeping an address only without its key', async () => {
  const here = machine({ 'grok-bot-export-account-health.json': exportOf(BOT) });
  await importGrokBot('connectors', chosen(await scanGrokBot('connectors', here)), { machine: here });
  const apps = readFileSync(join(here.home, 'Grok Bots', 'account-health', 'APPS.md'), 'utf8');
  expect(apps).toContain('- Linear: MCP server https://mcp.linear.app/mcp?team=x');
  expect(apps).toContain('- Gmail: connected app');
  expect(apps).not.toContain('abc');
});

it('reports a refused export file and reads the other, joining one Bot across files', async () => {
  const here = machine({
    'grok-bot-export-a.json': exportOf({ name: 'Desk', instructions: 'Run the desk.' }),
    'grok-bot-export-b.json': exportOf({ name: 'Desk', memories: ['Standup is at 9'] }),
    'grok-bot-export-c.json': exportOf({ name: 'Keys', api_key: 'x' }),
  });
  const scan = await scanGrokBot('projects', here);
  expect(scan.items.map(item => [item.name, item.status, item.reason])).toEqual([
    ['Desk', 'ready', undefined], ['grok-bot-export-c.json', 'skipped', 'grok-bot-credentials'],
  ]);
  expect((await scanGrokBot('memories', here)).items.map(item => item.name)).toEqual(['Desk · 1']);
});

it('refuses an item whose export changed after the scan', async () => {
  const here = machine({ 'grok-bot-export-account-health.json': exportOf(BOT) });
  const selection = chosen(await scanGrokBot('memories', here));
  writeFileSync(join(here.home, 'Downloads', 'grok-bot-export-account-health.json'), JSON.stringify(exportOf({ ...BOT, memories: ['Other'] })));
  const result = await importGrokBot('memories', selection, { machine: here });
  expect(result.items.map(item => [item.status, item.reason])).toEqual([['conflict', 'source-changed']]);
});

it('reads the chat of each exported Bot from the Grok Bot app, and says when the app is not here', () => {
  const here = machine({ 'grok-bot-export-account-health.json': exportOf(BOT) });
  expect(readGrokChats(here)).toBeNull();
  const put = (kind: string, value: unknown) => {
    const file = join(here.home, grokSlice(kind));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, value }));
  };
  put('roster.last-roster', { rows: [{ id: 'b1', name: 'Account Health' }, { id: 'b2', name: 'Not exported' }] });
  put('transcript.replicas.b1', { entries: [
    { kind: 'message', seq: 1, role: 'user', content: 'Who is at risk?', timestampMs: 1_754_000_000_000 },
    { kind: 'message', seq: 2, role: 'assistant', content: 'Acme, three weeks idle.', timestampMs: 1_754_000_060_000 },
  ] });
  put('transcript.replicas.b2', { entries: [{ kind: 'message', seq: 1, role: 'user', content: 'never read', timestampMs: 1 }] });
  expect(readGrokChats(here)).toEqual([{ sourceId: 'account health', title: 'Account Health', messages: [
    { role: 'user', text: 'Who is at risk?', at: 1_754_000_000_000 },
    { role: 'assistant', text: 'Acme, three weeks idle.', at: 1_754_000_060_000 },
  ] }]);
});
