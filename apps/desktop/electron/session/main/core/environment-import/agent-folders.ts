import { importedSkillDirectory, publishImportedSkill } from '../skill-library/publish';
import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { stringify } from 'yaml';
import { clip, oneLine, shortHash, slug, uniqueSlug } from '@shared/core/session-import/import-text';
import type { EnvironmentImportCategory, EnvironmentImportSelection } from '@shared/core/session-import/environment-import';
import type { SetupMachine } from './setup-machine';
import { importedSkillsRoot } from '../skill-library/plan';
import { isImportedProjectRegistered, registerImportedProject } from './projects';

/**
 * Agents from another app, each as one Gugu project folder under ~/<source folder>/<name>. Each category writes its own
 * files into that folder:
 *   projects   AGENTS.md (who it is, its instructions and notes) + CLAUDE.md, and the folder is registered as a project;
 *   memories   MEMORY.md;
 *   skills     one copy in the skill library's Imported group for this source;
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
  skills: { name: string; description: string; body: string; path?: string }[];
  /** One line each: the app, and where it was reached; never a key or a header value. */
  apps: { name: string; where: string }[];
};
export type AgentSource = {
  id: 'grok-bot' | 'workbuddy';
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
  folder: string; files: Record<string, string>; agentName: string; sourcePath?: string;
};
export type AgentScan = { count: number; items: AgentItem[]; absent?: true };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** ASCII folder names: a non-ASCII cwd breaks some agent CLIs' own config files (see session-home-dir.ts). */
function agentFolders(source: AgentSource, home: string, agents: readonly ImportedAgent[]): Map<ImportedAgent, string> {
  return new Map(agents.map(agent => {
    const identity = agent.name.toLowerCase();
    const simple = /^[a-z0-9]+(?: [a-z0-9]+)*$/.test(identity) && identity.length <= 45;
    const stem = slug(identity, 45);
    const folder = !stem ? 'agent-' + shortHash(agent.name).toString(16).padStart(8, '0')
      : simple ? stem : stem + '--' + hash(identity).slice(0, 12);
    return [agent, join(home, source.folder, folder)];
  }));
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
    return [{ ...base, folder: join(importedSkillsRoot(), `${source.id}-${name}-${hash(id).slice(0, 12)}`), sourcePath: skill.path,
      localSourceId: `${id}:${name}`, name: `${agent.name} / ${oneLine(skill.name) || name}`,
      files: { 'SKILL.md': text } }];
  });
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The trusted home may itself be redirected. Its import directories and files must be real directories and files. */
async function usableFolder(root: string, folder: string, create: boolean): Promise<boolean> {
  let parent = root;
  for (const component of relative(root, folder).split(sep)) {
    if (!component || component === '..') return false;
    parent = join(parent, component);
    if (create) await fs.mkdir(parent, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    try { if (!(await fs.lstat(parent)).isDirectory()) return false; }
    catch (error) { if (missing(error)) return !create; throw error; }
  }
  return true;
}

async function fileState(path: string, text: string): Promise<'missing' | 'same' | 'differs'> {
  try {
    const info = await fs.lstat(path);
    if (!info.isFile() || info.size !== Buffer.byteLength(text)) return 'differs';
    const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try { return (await file.stat()).isFile() && await file.readFile('utf8') === text ? 'same' : 'differs'; }
    finally { await file.close(); }
  } catch (error) { if (missing(error)) return 'missing'; throw error; }
}

async function withStatus(item: Omit<AgentItem, 'fingerprint' | 'status'>, root: string, category: Category): Promise<AgentItem> {
  const fingerprint = hash(JSON.stringify([item.folder, item.files]));
  const parent = category === 'skills' ? dirname(item.folder) : item.folder;
  const safeParent = await usableFolder(root, parent, false);
  const folder = safeParent && category === 'skills' ? await importedSkillDirectory(item.folder) : item.folder;
  if (!safeParent || !folder) return { ...item, fingerprint, status: 'conflict', reason: 'target-differs' };
  const present = await Promise.all(Object.entries(item.files).map(([path, text]) => fileState(join(folder, path), text)));
  if (present.includes('differs')) return { ...item, fingerprint, status: 'conflict', reason: 'target-differs' };
  const complete = present.every(state => state === 'same')
    && (category !== 'projects' || await isImportedProjectRegistered(item.folder));
  return { ...item, fingerprint, status: complete ? 'exists' : 'ready' };
}

function targetRoot(machine: SetupMachine, category: Category): string {
  return category === 'skills' ? dirname(dirname(importedSkillsRoot())) : machine.home;
}

export async function scanAgentFolders(source: AgentSource, category: Category, machine: SetupMachine): Promise<AgentScan> {
  const read = source.read(machine);
  if (!read) return { count: 0, items: [], absent: true };
  const { agents, refused } = read;
  const folders = agentFolders(source, machine.home, agents);
  const items = await Promise.all(agents.flatMap(agent => itemsFor(source, category, agent, folders.get(agent)!)).map(item => withStatus(item, targetRoot(machine, category), category)));
  if (category === 'projects') items.push(...refused.map(({ file, code }) => ({ localSourceId: `${source.id}:file:${file}`,
    name: file, fingerprint: null, status: 'skipped' as const, reason: source.id === 'workbuddy' ? code : `${source.id}-${code}`, folder: '', files: {}, agentName: '' })));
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
      const root = targetRoot(options.machine, category);
      if (category === 'skills') {
        if (!item.sourcePath || !await usableFolder(root, dirname(item.folder), true)) throw new Error('Invalid skill location');
        const { skillLibraryService } = await import('../skill-library/service');
        await publishImportedSkill(item.folder, async temporary => {
          await fs.writeFile(join(temporary, 'SKILL.md'), item.files['SKILL.md']!, { flag: 'wx', mode: 0o600 });
          await skillLibraryService.recordImported([{ dir: item.folder, from: source.id, path: item.sourcePath! }]);
        });
        results.push({ ...item, status: 'imported' });
        continue;
      }
      if (!await usableFolder(root, item.folder, true)) throw new Error('Import folder changed');
      for (const [path, text] of Object.entries(item.files)) {
        const target = join(item.folder, path);
        if (await fileState(target, text) === 'same') continue;
        const temp = join(item.folder, `.import-${randomUUID()}`);
        try {
          await fs.writeFile(temp, text, { flag: 'wx', mode: 0o600 });
          await fs.link(temp, target);
        } finally { await fs.rm(temp, { force: true }); }
      }
    } catch (error) {
      const conflict = (error as NodeJS.ErrnoException).code === 'EEXIST';
      results.push({ ...item, status: conflict ? 'conflict' : 'failed', reason: conflict ? 'target-differs' : 'write-failed' });
      continue;
    }
    if (category !== 'projects') { results.push({ ...item, status: 'imported' }); continue; }
    const registered = await registerImportedProject(item.folder, item.agentName, options.signal);
    results.push({ ...item, status: registered.status, ...(registered.reason ? { reason: registered.reason } : {}) });
  }
  return { items: results };
}
