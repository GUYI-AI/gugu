import { importErrorMessage } from '@shared/core/session-import/import-error-code';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { serverAddress } from '@shared/core/session-import/import-text';
import { redactSecretsInText } from '@shared/core/session-import/redact';
import type { AgentSource, ImportedAgent } from './agent-folders';
import { inside, multipleSourceAccounts, plainHomePath, type SetupMachine } from './setup-machine';

/**
 * WorkBuddy (Tencent) keeps everything under ~/.workbuddy: the app points its bundled CodeBuddy engine's config folder
 * there. Read from a real install (WorkBuddy 5.11.3, macOS), and from the expert files its own expert-manager skill
 * writes:
 *   experts       plugins/marketplaces/my-experts/.codebuddy-plugin/marketplace.json lists them; each plugin folder has
 *                 .codebuddy-plugin/plugin.json (agentName, displayName, profession, skills, teamInfo) and
 *                 agents/<agentName>.md, whose body is the persona;
 *   agents        agents/*.md, body = system prompt;
 *   the assistant IDENTITY.md + SOUL.md (who it is), MEMORY.md + USER.md (what it remembers), skills/<name>/SKILL.md and
 *                 mcp.json, in ~/.workbuddy or, signed in, ~/.workbuddy/user-<uid>-<org>/.
 * Each becomes one agent folder (agent-folders.ts). Only those files are opened, never through a link; an MCP server's
 * env and header values are never read, and text is scrubbed of token-shaped values.
 */
const MAX_FILE = 1024 * 1024;
type Refused = { file: string; code: string }[];
function invalid(refused: Refused, path: string): null {
  const file = basename(path);
  refused.push({ file, code: importErrorMessage('import-invalid-metadata', file) });
  return null;
}
type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' ? redactSecretsInText(value.trim()) : '';
/** A `{zh, en}` field or a plain string: the person's Chinese first, as WorkBuddy shows it. */
const shown = (value: unknown) => isRecord(value) ? text(value.zh) || text(value.en) : text(value);

function readText(machine: SetupMachine, path: string): string | null {
  if (!plainHomePath(machine, path)) return null;
  const raw = machine.fs.read(path, MAX_FILE, false, true);
  return raw ? raw.toString('utf8') : null;
}
function readJson(refused: Refused, machine: SetupMachine, path: string): unknown {
  const raw = readText(machine, path);
  if (raw === null) return undefined;
  try {
    const data: unknown = JSON.parse(raw);
    return isRecord(data) ? data : invalid(refused, path);
  } catch { return invalid(refused, path); }
}
/** A Markdown file with optional YAML frontmatter. */
function readMarkdown(refused: Refused, machine: SetupMachine, path: string): { fields: Record_; body: string } | null {
  const raw = readText(machine, path);
  if (raw === null) return null;
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!match && /^\uFEFF?---(?:\r?\n|$)/.test(raw)) return invalid(refused, path);
  let fields: unknown = {};
  try { fields = match ? parse(match[1]!) : {}; } catch { return invalid(refused, path); }
  if (fields !== null && !isRecord(fields)) return invalid(refused, path);
  return { fields: isRecord(fields) ? fields : {}, body: redactSecretsInText((match ? raw.slice(match[0].length) : raw).trim()) };
}
const folders = (machine: SetupMachine, path: string) =>
  (plainHomePath(machine, path) ? machine.fs.readdir(path) ?? [] : []).filter(name => machine.fs.lstat(join(path, name))?.isDirectory()).sort();

function readSkill(refused: Refused, machine: SetupMachine, folder: string): ImportedAgent['skills'][number] | null {
  const skill = readMarkdown(refused, machine, join(folder, 'SKILL.md'));
  if (!skill?.body) return null;
  return { name: text(skill.fields.name) || folder.split(/[\\/]/).pop()!, description: text(skill.fields.description), body: skill.body, path: join(folder, 'SKILL.md') };
}

function emptyAgent(name: string): ImportedAgent {
  return { name, title: '', description: '', instructions: '', notes: [], memory: null, skills: [], apps: [] };
}

function readExperts(refused: Refused, machine: SetupMachine, root: string): ImportedAgent[] {
  const market = join(root, 'plugins', 'marketplaces', 'my-experts');
  const manifest = readJson(refused, machine, join(market, '.codebuddy-plugin', 'marketplace.json'));
  if (isRecord(manifest) && !Array.isArray(manifest.plugins)) invalid(refused, join(market, '.codebuddy-plugin', 'marketplace.json'));
  const plugins = isRecord(manifest) && Array.isArray(manifest.plugins) ? manifest.plugins.filter(isRecord) : [];
  return plugins.flatMap(entry => {
    const folder = join(market, text(entry.source) || join('plugins', text(entry.name)));
    if (folder === join(market, 'plugins') || !inside(join(market, 'plugins'), folder)) return [];
    const plugin = ['.codebuddy-plugin', '.workbuddy-plugin'].map(meta => readJson(refused, machine, join(folder, meta, 'plugin.json'))).find(isRecord);
    if (!plugin) return [];
    const agentFile = (name: string) => name && !/[\\/]/.test(name) ? readMarkdown(refused, machine, join(folder, 'agents', `${name}.md`)) : null;
    const lead = agentFile(text(plugin.agentName) || text(plugin.name));
    if (!lead) return [];
    const team = isRecord(plugin.teamInfo) && Array.isArray(plugin.teamInfo.memberAgents) ? plugin.teamInfo.memberAgents.map(text).filter(Boolean) : [];
    const members = team.flatMap(name => {
      const member = agentFile(name);
      return member ? [[`### ${shown(member.fields.displayName) || name}`, '', member.body, ''].join('\n')] : [];
    });
    const skills = (Array.isArray(plugin.skills) ? plugin.skills : []).map(text).flatMap(path => {
      const skillFolder = join(folder, path);
      const skill = folder !== skillFolder && inside(folder, skillFolder) ? readSkill(refused, machine, skillFolder) : null;
      return skill ? [skill] : [];
    });
    return [{
      ...emptyAgent(shown(plugin.displayName) || shown(lead.fields.displayName) || text(plugin.name)),
      title: shown(plugin.profession), description: shown(plugin.displayDescription) || text(plugin.description),
      instructions: lead.body, skills,
      notes: members.length ? [['## Team members in WorkBuddy', '', ...members].join('\n')] : [],
    }];
  });
}

function readPlainAgents(refused: Refused, machine: SetupMachine, root: string): ImportedAgent[] {
  const folder = join(root, 'agents');
  return (plainHomePath(machine, folder) ? machine.fs.readdir(folder) ?? [] : []).filter(name => name.endsWith('.md')).sort().flatMap(name => {
    const agent = readMarkdown(refused, machine, join(folder, name));
    return agent?.body ? [{ ...emptyAgent(text(agent.fields.name) || name.slice(0, -3)),
      description: text(agent.fields.description), instructions: agent.body }] : [];
  });
}

function readMcpApps(refused: Refused, machine: SetupMachine, root: string): ImportedAgent['apps'] {
  const config = readJson(refused, machine, join(root, 'mcp.json'));
  const servers = isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers : {};
  return Object.entries(servers).flatMap(([name, server]) => {
    if (!isRecord(server)) return [];
    const url = text(server.url);
    const address = url ? serverAddress(url) : null;
    const headers = isRecord(server.headers) ? Object.keys(server.headers) : [];
    const env = isRecord(server.env) ? Object.keys(server.env) : [];
    const where = url ? address ? `MCP server ${address}` : 'MCP server (address left out: it carried a key)'
      : text(server.command) ? 'local MCP server' : 'MCP server';
    const fill = [...headers.map(key => `header ${key}`), ...env.map(key => `env ${key}`)];
    return [{ name, where: `${where}${fill.length ? `; to fill in: ${fill.join(', ')}` : ''}` }];
  });
}

/** WorkBuddy's own assistant: its persona, its memory, the person's skills and MCP servers, from each user folder. */
function readAssistant(refused: Refused, machine: SetupMachine, root: string): ImportedAgent[] {
  const homes = [root, ...(machine.fs.readdir(root) ?? []).filter(name => /^user-/.test(name)).sort().map(name => join(root, name))]
    .filter(path => machine.fs.lstat(path)?.isDirectory());
  const part = (file: string) => homes.map(home => readMarkdown(refused, machine, join(home, file))?.body ?? '').filter(Boolean).join('\n\n');
  const instructions = [part('IDENTITY.md'), part('SOUL.md')].filter(Boolean).join('\n\n');
  const memory = [part('MEMORY.md'), part('USER.md')].filter(Boolean).join('\n\n');
  const skills = homes.flatMap(home => folders(machine, join(home, 'skills')).flatMap(name => {
    const skill = readSkill(refused, machine, join(home, 'skills', name));
    return skill ? [skill] : [];
  }));
  const apps = homes.flatMap(home => readMcpApps(refused, machine, home));
  if (!instructions && !memory && !skills.length && !apps.length) return [];
  const count = memory.split('\n').filter(line => /^\s*[-*]\s+\S/.test(line)).length || (memory ? 1 : 0);
  return [{ ...emptyAgent('WorkBuddy'), instructions, skills, apps,
    memory: memory ? { count, text: `# Notes from WorkBuddy\n\n${memory}\n` } : null }];
}

export const workBuddySource: AgentSource = {
  id: 'workbuddy', label: 'WorkBuddy', folder: 'WorkBuddy Agents',
  read(machine) {
    const root = join(machine.home, '.workbuddy');
    if (!machine.fs.lstat(root)?.isDirectory()) return null;
    if (multipleSourceAccounts(folders(machine, root).filter(name => name.startsWith('user-')))) {
      return { agents: [], refused: [{ file: 'WorkBuddy', code: importErrorMessage('history-multiple-accounts') }] };
    }
    const refused: Refused = [];
    const seen = new Set<string>();
    const agents = [...readAssistant(refused, machine, root), ...readExperts(refused, machine, root), ...readPlainAgents(refused, machine, root)]
      .filter(agent => agent.name && !seen.has(agent.name.toLowerCase()) && seen.add(agent.name.toLowerCase()));
    return { agents, refused };
  },
};
