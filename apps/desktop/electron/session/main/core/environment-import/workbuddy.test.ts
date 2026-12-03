import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { importAgentFolders, scanAgentFolders } from './agent-folders';
import { thisMachine } from './setup-machine';
import { workBuddySource } from './workbuddy';

vi.mock('./projects', () => ({ isImportedProjectRegistered: async () => true, registerImportedProject: async () => ({ status: 'imported' }) }));

const homes: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

/** The layout of WorkBuddy 5.11.3: an expert as its expert-manager skill writes and registers it, an agent, the assistant. */
function workBuddyHome() {
  const home = mkdtempSync(join(tmpdir(), 'gugu-workbuddy-import-'));
  homes.push(home);
  vi.stubEnv('GUGU_HOME', home);
  const put = (path: string, body: unknown) => {
    const file = join(home, '.workbuddy', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
    return file;
  };
  const expert = 'plugins/marketplaces/my-experts';
  put(`${expert}/.codebuddy-plugin/marketplace.json`, { name: 'my-experts', plugins: [
    { name: 'contract-reviewer', source: './plugins/contract-reviewer', description: 'Reviews supplier contracts' },
    { name: 'escape', source: '../../../../outside', description: 'Not inside the experts folder' },
  ] });
  put(`${expert}/plugins/contract-reviewer/.codebuddy-plugin/plugin.json`, {
    name: 'contract-reviewer', agents: ['./agents/contract-reviewer.md'], skills: ['./skills/clause-check'],
    expertType: 'agent', agentName: 'contract-reviewer',
    displayName: { en: 'Contract Reviewer', zh: '合同审查官' }, profession: { en: 'Legal reviewer', zh: '法务审查' },
    displayDescription: { en: 'Flags risky clauses.', zh: '审阅供应商合同，标出风险条款。' },
  });
  put(`${expert}/plugins/contract-reviewer/agents/contract-reviewer.md`,
    '---\nname: contract-reviewer\ndescription: "Reviews supplier contracts"\nmaxTurns: 50\nskills: [clause-check]\n---\n\n# 合同审查官\n\n你负责审阅供应商合同。\n');
  put(`${expert}/plugins/contract-reviewer/skills/clause-check/SKILL.md`, '---\nname: clause-check\ndescription: 逐条检查合同条款\n---\n\n1. 付款\n2. 违约\n');
  put('agents/weekly-report.md', '---\nname: weekly-report\ndescription: Writes the weekly report\nagentMode: manual\n---\n\nYou write the weekly report.\n');
  put('IDENTITY.md', '# Identity\n\n我是 WorkBuddy。\n');
  put('user-42-personal/MEMORY.md', '# Memory\n\n- 周报发给张经理\n- 用户在上海\n');
  put('skills/meeting-notes/SKILL.md', '---\nname: meeting-notes\ndescription: 整理会议纪要\n---\n\n议题、结论、待办。\n');
  put('mcp.json', { mcpServers: {
    tapd: { type: 'http', url: 'https://mcp.tapd.cn/mcp', headers: { Authorization: 'Bearer real-secret-value' } },
    files: { command: 'npx', args: ['-y', 'server-filesystem'], env: { TOKEN: 'real-env-secret' } },
  } });
  return { ...thisMachine(), home };
}
const chosen = (scan: Awaited<ReturnType<typeof scanAgentFolders>>) =>
  scan.items.filter(item => item.status === 'ready').map(item => ({ localSourceId: item.localSourceId, fingerprint: item.fingerprint! }));

it('brings the assistant, each registered expert and each agent over as one folder each', async () => {
  const here = workBuddyHome();
  const scan = await scanAgentFolders(workBuddySource, 'projects', here);
  expect(scan.items.map(item => item.name)).toEqual(['WorkBuddy', '合同审查官', 'weekly-report']);
  await importAgentFolders(workBuddySource, 'projects', chosen(scan), { machine: here });
  expect(scan.items[1]!.folder).toMatch(/WorkBuddy Agents[\\/]agent-[0-9a-f]{8}$/);
  const expert = readFileSync(join(scan.items[1]!.folder, 'AGENTS.md'), 'utf8');
  expect(expert).toContain('_法务审查_');
  expect(expert).toContain('你负责审阅供应商合同。');
  expect(readFileSync(join(here.home, 'WorkBuddy Agents', 'workbuddy', 'AGENTS.md'), 'utf8')).toContain('我是 WorkBuddy。');
});

it('takes memory from signed-in user folders, skills per agent, and MCP servers without any value', async () => {
  const here = workBuddyHome();
  expect((await scanAgentFolders(workBuddySource, 'memories', here)).items.map(item => item.name)).toEqual(['WorkBuddy · 2']);
  const skills = await scanAgentFolders(workBuddySource, 'skills', here);
  expect(skills.items.map(item => item.name)).toEqual(['WorkBuddy / meeting-notes', '合同审查官 / clause-check']);
  await importAgentFolders(workBuddySource, 'connectors', chosen(await scanAgentFolders(workBuddySource, 'connectors', here)), { machine: here });
  const apps = readFileSync(join(here.home, 'WorkBuddy Agents', 'workbuddy', 'APPS.md'), 'utf8');
  expect(apps).toContain('- tapd: MCP server https://mcp.tapd.cn/mcp; to fill in: header Authorization');
  expect(apps).toContain('- files: local MCP server; to fill in: env TOKEN');
  expect(apps).not.toMatch(/real-secret-value|real-env-secret/);
});

it('is absent without WorkBuddy, and never follows a link', async () => {
  const here = { ...thisMachine(), home: mkdtempSync(join(tmpdir(), 'gugu-workbuddy-none-')) };
  homes.push(here.home);
  expect(await scanAgentFolders(workBuddySource, 'projects', here)).toEqual({ count: 0, items: [], absent: true });
  const linked = workBuddyHome();
  const secret = join(linked.home, 'secret.md');
  writeFileSync(secret, 'never read');
  rmSync(join(linked.home, '.workbuddy', 'agents', 'weekly-report.md'));
  symlinkSync(secret, join(linked.home, '.workbuddy', 'agents', 'weekly-report.md'));
  const names = (await scanAgentFolders(workBuddySource, 'projects', linked)).items.map(item => item.name);
  expect(names).not.toContain('weekly-report');
});

it('reports malformed marketplace data and frontmatter while keeping unrelated agents', async () => {
  const here = workBuddyHome();
  const root = join(here.home, '.workbuddy');
  writeFileSync(join(root, 'plugins', 'marketplaces', 'my-experts', '.codebuddy-plugin', 'marketplace.json'), '{');
  writeFileSync(join(root, 'agents', 'weekly-report.md'), '---\nname: [\n---\nUnusable');
  const scan = await scanAgentFolders(workBuddySource, 'projects', here);
  expect(scan.items.filter(row => row.status === 'skipped').map(row => row.reason).sort()).toEqual([
    'import-invalid-metadata:marketplace.json', 'import-invalid-metadata:weekly-report.md',
  ]);
  expect(scan.items.find(row => row.name === 'WorkBuddy')?.status).toBe('ready');
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('distinguishes a denied WorkBuddy folder from an absent one', async () => {
  const here = workBuddyHome();
  const root = join(here.home, '.workbuddy');
  chmodSync(root, 0);
  try { await expect(scanAgentFolders(workBuddySource, 'projects', here)).rejects.toThrow('import-permission-denied:.workbuddy'); }
  finally { chmodSync(root, 0o700); }
});
