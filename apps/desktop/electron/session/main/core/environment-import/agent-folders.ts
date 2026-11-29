import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import { clip, oneLine, shortHash, uniqueSlug } from '@shared/core/session-import/grok-bot/grok-import';
import type { EnvironmentImportCategory, EnvironmentImportSelection } from '@shared/core/session-import/environment-import';
import type { SetupMachine } from './grok-bot/setup-machine';
import { registerImportedProject } from './projects';

/**
 * Agents from another app, each as one Gugu project folder under ~/<source folder>/<name>. Each category writes its own
 * files into that folder:
 *   projects   AGENTS.md (who it is, its instructions and notes) + CLAUDE.md, and the folder is registered as a project;
 *   memories   MEMORY.md;
 *   skills     .claude/skills/<name>/SKILL.md and .agents/skills/<name>/SKILL.md;
 *   connectors APPS.md, the apps to connect again (no configuration is written).
 * A file already there is never overwritten: the same content is "existing", other content is a conflict.
 * A source only reads its app's files into ImportedAgent; it writes nothing.
 */
export type ImportedAgent = {
  name: string;
  title: string;
  description: string;
  instructions: string;
  /** Further AGENTS.md sections (a Grok Bot's routines), already Markdown. */
  notes: string[];
  memory: { count: number; text: string } | null;
  skills: { name: string; description: string; body: string }[];
  /** One line each: the app, and where it was reached; never a key or a header value. */
  apps: { name: string; where: string }[];
};
export type AgentSource = {
  id: string;
  /** The app's name, as people know it. */
  label: string;
  /** The folder under the home folder that holds one folder per imported agent. */
  folder: string;
  /** Null when the app is not on this computer. */
  read(machine: SetupMachine): { agents: ImportedAgent[]; refused: { file: string; code: string }[] } | null;
};

type Category = Exclude<EnvironmentImportCategory, 'tasks'>;
type Status = 'ready' | 'exists' | 'conflict' | 'skipped' | 'imported' | 'failed';
export type AgentItem = {
  localSourceId: string; name: string; fingerprint: string | null; status: Status; reason?: string;
  folder: string; files: Record<string, string>; agentName: string;
};
export type AgentScan = { count: number; items: AgentItem[]; absent?: true };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** ASCII folder names: a non-ASCII cwd breaks some agent CLIs' own config files (see session-home-dir.ts). */
function agentFolders(source: AgentSource, home: string, agents: readonly ImportedAgent[]): Map<ImportedAgent, string> {
  const taken = new Set<string>();
  return new Map(agents.map(agent => [agent, join(home, source.folder,
    uniqueSlug(agent.name, `agent-${shortHash(agent.name).toString(16).padStart(8, '0')}`, taken, 48))]));
}

function agentsFile(source: AgentSource, agent: ImportedAgent): string {
  return [
    `# ${agent.name}`, '',
    ...(agent.title ? [`_${agent.title}_`, ''] : []),
    ...(agent.description ? [agent.description, ''] : []),
    `You were brought over from ${source.label}. MEMORY.md holds what you remembered there and APPS.md the apps you used, when they were imported too.`, '',
    '## Instructions', '',
    agent.instructions || `(${source.label} gave no instructions.)`, '',
    ...agent.notes.flatMap(note => [note.trimEnd(), '']),
  ].join('\n').trimEnd() + '\n';
}

function appsFile(source: AgentSource, agent: ImportedAgent): string {
  return [`# Apps ${agent.name} used in ${source.label}`, '',
    'Connect each again in Gugu. Keys and passwords were not brought over.', '',
    ...agent.apps.map(app => `- ${app.name}: ${app.where}`)].join('\n') + '\n';
}

function itemsFor(source: AgentSource, category: Category, agent: ImportedAgent, folder: string): Omit<AgentItem, 'fingerprint' | 'status'>[] {
  const id = `${source.id}:${category}:${agent.name.toLowerCase()}`;
  const base = { folder, agentName: agent.name };
  if (category === 'projects') return [{ ...base, localSourceId: id, name: agent.name,
    files: { 'AGENTS.md': agentsFile(source, agent), 'CLAUDE.md': '@AGENTS.md\n' } }];
  if (category === 'memories') return agent.memory ? [{ ...base, localSourceId: id,
    name: `${agent.name} · ${agent.memory.count}`, files: { 'MEMORY.md': agent.memory.text } }] : [];
  if (category === 'connectors') return agent.apps.length ? [{ ...base, localSourceId: id,
    name: `${agent.name}: ${agent.apps.map(app => app.name).join(', ')}`, files: { 'APPS.md': appsFile(source, agent) } }] : [];
  const taken = new Set<string>();
  return agent.skills.flatMap((skill, index) => {
    const body = skill.body.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    if (!body) return [];
    const name = uniqueSlug(skill.name, `skill-${index + 1}`, taken);
    const description = clip(oneLine(skill.description || body.split('\n').find(line => line.trim())!.replace(/^#+\s*/, '')), 1024);
    const text = `---\n${stringify({ name, description }).trimEnd()}\n---\n\n${body}\n`;
    return [{ ...base, localSourceId: `${id}:${name}`, name: `${agent.name} / ${oneLine(skill.name) || name}`,
      files: { [join('.claude', 'skills', name, 'SKILL.md')]: text, [join('.agents', 'skills', name, 'SKILL.md')]: text } }];
  });
}

async function readIfThere(path: string): Promise<string | null> {
  try { return await fs.readFile(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function withStatus(item: Omit<AgentItem, 'fingerprint' | 'status'>): Promise<AgentItem> {
  const fingerprint = hash(JSON.stringify([item.folder, item.files]));
  const present = await Promise.all(Object.entries(item.files).map(async ([path, text]) => {
    const found = await readIfThere(join(item.folder, path));
    return found === null ? 'missing' : found === text ? 'same' : 'differs';
  }));
  if (present.includes('differs')) return { ...item, fingerprint, status: 'conflict', reason: 'target-differs' };
  return { ...item, fingerprint, status: present.every(state => state === 'same') ? 'exists' : 'ready' };
}

export async function scanAgentFolders(source: AgentSource, category: Category, machine: SetupMachine): Promise<AgentScan> {
  const read = source.read(machine);
  if (!read) return { count: 0, items: [], absent: true };
  const { agents, refused } = read;
  const folders = agentFolders(source, machine.home, agents);
  const items = await Promise.all(agents.flatMap(agent => itemsFor(source, category, agent, folders.get(agent)!)).map(withStatus));
  if (category === 'projects') items.push(...refused.map(({ file, code }) => ({ localSourceId: `${source.id}:file:${file}`,
    name: file, fingerprint: null, status: 'skipped' as const, reason: `${source.id}-${code}`, folder: '', files: {}, agentName: '' })));
  return { count: items.filter(item => item.status === 'ready').length, items };
}

/** Writes each chosen item that is still as scanned; a file that appeared meanwhile is left alone. */
export async function importAgentFolders(source: AgentSource, category: Category, selection: readonly EnvironmentImportSelection[],
  options: { signal?: AbortSignal; machine: SetupMachine }): Promise<{ items: AgentItem[] }> {
  const scan = await scanAgentFolders(source, category, options.machine);
  const byId = new Map(scan.items.map(item => [item.localSourceId, item]));
  const results: AgentItem[] = [];
  for (const chosen of selection) {
    options.signal?.throwIfAborted();
    const item = byId.get(chosen.localSourceId);
    if (!item || item.fingerprint !== chosen.fingerprint || item.status !== 'ready') {
      results.push(item && item.status !== 'ready' ? item : { ...(item ?? { localSourceId: chosen.localSourceId, name: chosen.localSourceId,
        folder: '', files: {}, agentName: '' }), fingerprint: chosen.fingerprint, status: 'conflict', reason: 'source-changed' });
      continue;
    }
    try {
      for (const [path, text] of Object.entries(item.files)) {
        const target = join(item.folder, path);
        await fs.mkdir(dirname(target), { recursive: true });
        if (await readIfThere(target) === text) continue;
        await fs.writeFile(target, text, { flag: 'wx' });
      }
    } catch {
      results.push({ ...item, status: 'failed', reason: 'write-failed' });
      continue;
    }
    if (category !== 'projects') { results.push({ ...item, status: 'imported' }); continue; }
    const registered = await registerImportedProject(item.folder, item.agentName, options.signal);
    results.push({ ...item, status: registered.status, ...(registered.reason ? { reason: registered.reason } : {}) });
  }
  return { items: results };
}
