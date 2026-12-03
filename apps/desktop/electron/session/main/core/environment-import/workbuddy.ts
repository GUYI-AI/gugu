import { isAbsolute, join, relative } from 'node:path';
import { parse } from 'yaml';
import { serverAddress } from '@shared/core/session-import/grok-bot/grok-import';
import { redactSecretsInText } from '@shared/core/session-import/grok-bot/redact';
import type { AgentSource, ImportedAgent } from './agent-folders';
import { plainHomePath, type SetupMachine } from './grok-bot/setup-machine';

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
function readJson(machine: SetupMachine, path: string): unknown {
  const raw = readText(machine, path);
  if (raw === null) return undefined;
  try { return JSON.parse(raw) as unknown; } catch { return undefined; }
}
/** A Markdown file with optional YAML frontmatter. */
function readMarkdown(machine: SetupMachine, path: string): { fields: Record_; body: string } | null {
  const raw = readText(machine, path);
  if (raw === null) return null;
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  let fields: unknown = {};
  try { fields = match ? parse(match[1]!) : {}; } catch { fields = {}; }
  return { fields: isRecord(fields) ? fields : {}, body: redactSecretsInText((match ? raw.slice(match[0].length) : raw).trim()) };
}
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return Boolean(part) && !part.startsWith('..') && !isAbsolute(part);
};
const folders = (machine: SetupMachine, path: string) =>
  (plainHomePath(machine, path) ? machine.fs.readdir(path) ?? [] : []).filter(name => machine.fs.lstat(join(path, name))?.isDirectory()).sort();

function readSkill(machine: SetupMachine, folder: string): ImportedAgent['skills'][number] | null {
  const skill = readMarkdown(machine, join(folder, 'SKILL.md'));
  if (!skill?.body) return null;
  return { name: text(skill.fields.name) || folder.split(/[\\/]/).pop()!, description: text(skill.fields.description), body: skill.body, path: join(folder, 'SKILL.md') };
}

function emptyAgent(name: string): ImportedAgent {
  return { name, title: '', description: '', instructions: '', notes: [], memory: null, skills: [], apps: [] };
}

function readExperts(machine: SetupMachine, root: string): ImportedAgent[] {
  const market = join(root, 'plugins', 'marketplaces', 'my-experts');
  const manifest = readJson(machine, join(market, '.codebuddy-plugin', 'marketplace.json'));
  const plugins = isRecord(manifest) && Array.isArray(manifest.plugins) ? manifest.plugins.filter(isRecord) : [];
  return plugins.flatMap(entry => {
    const folder = join(market, text(entry.source) || join('plugins', text(entry.name)));
    if (!inside(join(market, 'plugins'), folder)) return [];
    const plugin = ['.codebuddy-plugin', '.workbuddy-plugin'].map(meta => readJson(machine, join(folder, meta, 'plugin.json'))).find(isRecord);
    if (!plugin) return [];
    const agentFile = (name: string) => name && !/[\\/]/.test(name) ? readMarkdown(machine, join(folder, 'agents', `${name}.md`)) : null;
    const lead = agentFile(text(plugin.agentName) || text(plugin.name));
    if (!lead) return [];
    const team = isRecord(plugin.teamInfo) && Array.isArray(plugin.teamInfo.memberAgents) ? plugin.teamInfo.memberAgents.map(text).filter(Boolean) : [];
    const members = team.flatMap(name => {
      const member = agentFile(name);
      return member ? [[`### ${shown(member.fields.displayName) || name}`, '', member.body, ''].join('\n')] : [];
    });
    const skills = (Array.isArray(plugin.skills) ? plugin.skills : []).map(text).flatMap(path => {
      const skillFolder = join(folder, path);
      const skill = inside(folder, skillFolder) ? readSkill(machine, skillFolder) : null;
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

function readPlainAgents(machine: SetupMachine, root: string): ImportedAgent[] {
  const folder = join(root, 'agents');
  return (plainHomePath(machine, folder) ? machine.fs.readdir(folder) ?? [] : []).filter(name => name.endsWith('.md')).sort().flatMap(name => {
    const agent = readMarkdown(machine, join(folder, name));
    return agent?.body ? [{ ...emptyAgent(text(agent.fields.name) || name.slice(0, -3)),
      description: text(agent.fields.description), instructions: agent.body }] : [];
  });
}

function readMcpApps(machine: SetupMachine, root: string): ImportedAgent['apps'] {
  const config = readJson(machine, join(root, 'mcp.json'));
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
function readAssistant(machine: SetupMachine, root: string): ImportedAgent[] {
  const homes = [root, ...(machine.fs.readdir(root) ?? []).filter(name => /^user-/.test(name)).sort().map(name => join(root, name))]
    .filter(path => machine.fs.lstat(path)?.isDirectory());
  const part = (file: string) => homes.map(home => readMarkdown(machine, join(home, file))?.body ?? '').filter(Boolean).join('\n\n');
  const instructions = [part('IDENTITY.md'), part('SOUL.md')].filter(Boolean).join('\n\n');
  const memory = [part('MEMORY.md'), part('USER.md')].filter(Boolean).join('\n\n');
  const skills = homes.flatMap(home => folders(machine, join(home, 'skills')).flatMap(name => {
    const skill = readSkill(machine, join(home, 'skills', name));
    return skill ? [skill] : [];
  }));
  const apps = homes.flatMap(home => readMcpApps(machine, home));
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
    if (folders(machine, root).filter(name => name.startsWith('user-')).length > 1) {
      return { agents: [], refused: [{ file: 'WorkBuddy', code: 'multiple-accounts' }] };
    }
    const seen = new Set<string>();
    const agents = [...readAssistant(machine, root), ...readExperts(machine, root), ...readPlainAgents(machine, root)]
      .filter(agent => agent.name && !seen.has(agent.name.toLowerCase()) && seen.add(agent.name.toLowerCase()));
    return { agents, refused: [] };
  },
};
