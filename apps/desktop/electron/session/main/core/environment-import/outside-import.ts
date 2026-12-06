import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  EnvironmentImportSelection, OutsideImportCategory, EnvironmentImportSource,
} from '@shared/core/session-import/environment-import';
import { importedSkillsRoot } from '../skill-library/plan';
import { publishImportedSkill } from '../skill-library/publish';
import { skillLibraryService } from '../skill-library/service';
import { readGrokBot } from './grok-bot';
import { lstatOrNull, missingOrThrow, sha256, type OutsideConnector, type OutsideRead, type OutsideSkill } from './outside-read';
import { readWorkBuddy } from './workbuddy';

/**
 * Skills and connectors from an app that is not an agent harness here (Grok Bot, WorkBuddy).
 *   skills      each one copied into the skill library's imported folder, recorded with its source app and where it
 *               came from, so the library folds it under that app;
 *   connectors  one reconnect guide per app in Downloads: names and safe connection facts, nothing that connects.
 * Nothing else of the app is imported.
 */
const SOURCES: Record<EnvironmentImportSource, { label: string; read: () => Promise<OutsideRead | null> }> = {
  'grok-bot': { label: 'Grok Bot', read: () => readGrokBot() },
  workbuddy: { label: 'WorkBuddy', read: () => readWorkBuddy() },
};

type Status = 'ready' | 'existing' | 'conflict' | 'skipped' | 'imported' | 'failed';
type Item = { localSourceId: string; name: string; fingerprint: string | null; status: Status; reason?: string };
type SkillItem = Item & { skill: OutsideSkill; target: string };
type OutsideScan = { count: number; items: Item[]; absent?: true };

const slug = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const treeFingerprint = (files: ReadonlyMap<string, Buffer>) =>
  sha256(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => [path, sha256(content)])));

async function readTarget(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const walk = async (folder: string, prefix: string) => {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name), key = prefix + entry.name;
      if (entry.isDirectory()) await walk(path, key + '/');
      else files.set(key, await fs.readFile(path));
    }
  };
  await walk(await fs.realpath(dir), '');
  return files;
}

async function skillItems(source: EnvironmentImportSource, skills: readonly OutsideSkill[]): Promise<SkillItem[]> {
  const root = importedSkillsRoot();
  return Promise.all(skills.map(async (skill): Promise<SkillItem> => {
    const localSourceId = `${source}:skill:${skill.key}`;
    const target = join(root, `${source}-${slug(skill.name) || 'skill'}-${sha256(localSourceId).slice(0, 12)}`);
    const item = { localSourceId, name: skill.name, fingerprint: treeFingerprint(skill.files), skill, target };
    if (!await lstatOrNull(target)) return { ...item, status: 'ready' };
    const present = await readTarget(target).catch(() => null);
    return present && treeFingerprint(present) === item.fingerprint
      ? { ...item, status: 'existing' } : { ...item, status: 'conflict', reason: 'target-differs' };
  }));
}

function guidePath(source: EnvironmentImportSource): string {
  return join(homedir(), 'Downloads', `${SOURCES[source].label} connectors to reconnect.md`);
}
const guideLine = (connector: OutsideConnector) =>
  `- **${connector.name}**: ${connector.where}${connector.fill.length ? `. To fill in again: ${connector.fill.join(', ')}` : ''}`;

function guide(source: EnvironmentImportSource, connectors: readonly OutsideConnector[]): string {
  const { label } = SOURCES[source];
  const owners = [...new Set(connectors.map((connector) => connector.owner))];
  return [`# ${label} connectors to reconnect`, '',
    `Written by Gugu's data import; importing ${label} connectors again rewrites this file. Keys, passwords and commands were not brought over: connect each one again in Gugu.`, '',
    ...owners.flatMap((owner) => [`## ${owner}`, '', ...connectors.filter((connector) => connector.owner === owner).map(guideLine), '']),
  ].join('\n').trimEnd() + '\n';
}

async function connectorItems(source: EnvironmentImportSource, connectors: readonly OutsideConnector[]): Promise<Item[]> {
  const written = await fs.readFile(guidePath(source), 'utf8').catch((error: unknown) => missingOrThrow(error, guidePath(source)));
  return connectors.map((connector) => {
    const line = guideLine(connector);
    return { localSourceId: `${source}:connector:${sha256(JSON.stringify([connector.owner, connector.name]))}`,
      name: connector.owner === SOURCES[source].label ? connector.name : `${connector.owner} / ${connector.name}`,
      fingerprint: sha256(line), status: written?.split('\n').includes(line) ? 'existing' : 'ready' };
  });
}

async function inspect(source: EnvironmentImportSource, category: OutsideImportCategory) {
  const read = await SOURCES[source].read();
  if (!read) return null;
  const refused: Item[] = read.refused.map((reason) => ({ localSourceId: `${source}:refused:${reason}`,
    name: reason.slice(reason.indexOf(':') + 1), fingerprint: null, status: 'skipped', reason }));
  const items = category === 'skills' ? await skillItems(source, read.skills) : await connectorItems(source, read.connectors);
  return { read, items, refused };
}

export async function scanOutsideImport(source: EnvironmentImportSource, category: OutsideImportCategory): Promise<OutsideScan> {
  const found = await inspect(source, category);
  if (!found) return { count: 0, items: [], absent: true };
  const items = [...found.items.map(({ localSourceId, name, fingerprint, status, reason }) =>
    ({ localSourceId, name, fingerprint, status, ...(reason ? { reason } : {}) })), ...found.refused];
  return { count: items.filter((item) => item.status === 'ready').length, items };
}

async function publishSkill(source: EnvironmentImportSource, item: SkillItem): Promise<void> {
  await publishImportedSkill(item.target, async (temporary) => {
    for (const [path, content] of item.skill.files) {
      await fs.mkdir(dirname(join(temporary, path)), { recursive: true, mode: 0o700 });
      await fs.writeFile(join(temporary, path), content, { flag: 'wx', mode: 0o600 });
    }
    await skillLibraryService.recordImported([{ dir: item.target, from: source, path: item.skill.from }]);
  });
}

async function writeGuide(source: EnvironmentImportSource, connectors: readonly OutsideConnector[]): Promise<void> {
  const path = guidePath(source);
  await fs.mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, guide(source, connectors), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path);
  } finally { await fs.rm(temporary, { force: true }); }
}

/** Imports each chosen item that is still as scanned. Selection never carries a path from the renderer. */
export async function importOutside(source: EnvironmentImportSource, category: OutsideImportCategory,
  selection: readonly EnvironmentImportSelection[], signal: AbortSignal): Promise<{ items: Item[] }> {
  const found = await inspect(source, category);
  const byId = new Map((found?.items ?? []).map((item) => [item.localSourceId, item]));
  const chosen: Item[] = [];
  const results: Item[] = [];
  for (const { localSourceId, fingerprint } of new Map(selection.map((one) => [one.localSourceId, one])).values()) {
    const item = byId.get(localSourceId);
    if (!item || item.fingerprint !== fingerprint) results.push({ localSourceId, name: item?.name ?? localSourceId, fingerprint, status: 'conflict', reason: 'source-changed' });
    else if (item.status !== 'ready') results.push(item);
    else chosen.push(item);
  }
  if (!chosen.length) return { items: results };
  signal.throwIfAborted();
  if (category === 'connectors') {
    try {
      await writeGuide(source, found!.read.connectors);
      results.push(...chosen.map((item) => ({ ...item, status: 'imported' as const })));
    } catch { results.push(...chosen.map((item) => ({ ...item, status: 'failed' as const, reason: 'write-failed' }))); }
    return { items: results };
  }
  for (const item of chosen as SkillItem[]) {
    signal.throwIfAborted();
    try {
      await publishSkill(source, item);
      results.push({ ...item, status: 'imported' });
    } catch (error) {
      const exists = (error as NodeJS.ErrnoException).code === 'EEXIST';
      results.push({ ...item, status: exists ? 'conflict' : 'failed', reason: exists ? 'target-differs' : 'write-failed' });
    }
  }
  return { items: results };
}
