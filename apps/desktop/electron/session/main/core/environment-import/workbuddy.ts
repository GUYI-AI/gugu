import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { listOrEmpty, lstatOrNull, readPlainFile, readSkillFolder, remoteWhere, sha256, type OutsideRead } from './outside-read';

/**
 * WorkBuddy (Tencent) keeps everything under ~/.workbuddy, and, signed in, under ~/.workbuddy/user-<uid>-<org>/:
 *   skills/<name>/SKILL.md                                   the person's skills;
 *   plugins/marketplaces/my-experts/…/plugin.json `skills`   the skills of experts the person made;
 *   mcp.json `mcpServers`                                    MCP servers (url, or command + args, headers, env).
 * Seen in WorkBuddy 5.11.3 on macOS. Only those files are opened; an MCP server's command, arguments, header and env
 * values are never carried, only header and env names. With more than one account folder, only the one used last is read.
 */
const MAX_JSON = 1024 * 1024;
/** How deep `lastChange` looks into an account folder. */
const LAST_CHANGE_DEPTH = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return Boolean(part) && part !== '..' && !part.startsWith('..' + sep) && !part.includes(':');
};

async function readJson(path: string, read: OutsideRead, label: string): Promise<Record<string, unknown> | null> {
  const bytes = await readPlainFile(path, MAX_JSON);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (isRecord(value)) return value;
  } catch { /* said below */ }
  read.refused.push(`import-invalid-metadata:${label}`);
  return null;
}

async function folders(path: string): Promise<string[]> {
  const names = [];
  for (const name of await listOrEmpty(path)) if ((await lstatOrNull(join(path, name)))?.isDirectory()) names.push(name);
  return names;
}

/**
 * @@@last-used account - WorkBuddy keeps signed-out accounts' folders, so the account used last is the folder holding
 * the newest change. Not checked against a real WorkBuddy with two accounts: it assumes an account in use writes some
 * file under its own folder. Links are not followed and what cannot be read is passed over, so one bad entry never
 * stops the import.
 */
async function lastChange(path: string, depth = LAST_CHANGE_DEPTH): Promise<number> {
  const stat = await fs.lstat(path).catch(() => null);
  if (!stat?.isDirectory() || depth === 0) return stat?.mtimeMs ?? 0;
  let newest = stat.mtimeMs;
  for (const name of await fs.readdir(path).catch(() => [])) newest = Math.max(newest, await lastChange(join(path, name), depth - 1));
  return newest;
}

async function lastUsedAccount(root: string): Promise<string[]> {
  let last: { home: string; time: number } | null = null;
  for (const name of (await folders(root)).filter((one) => one.startsWith('user-'))) {
    const time = await lastChange(join(root, name));
    if (!last || time > last.time) last = { home: join(root, name), time };
  }
  return last ? [last.home] : [];
}

async function addSkill(read: OutsideRead, root: string, folder: string): Promise<void> {
  const skill = await readSkillFolder(folder, read.refused);
  if (skill) read.skills.push({ key: sha256(relative(root, folder)), name: skill.name, files: skill.files, from: folder });
}

async function readExpertSkills(read: OutsideRead, root: string, home: string): Promise<void> {
  const market = join(home, 'plugins', 'marketplaces', 'my-experts');
  const manifest = await readJson(join(market, '.codebuddy-plugin', 'marketplace.json'), read, 'marketplace.json');
  for (const entry of Array.isArray(manifest?.plugins) ? manifest.plugins.filter(isRecord) : []) {
    const plugin = join(market, text(entry.source) || join('plugins', text(entry.name)));
    if (!inside(join(market, 'plugins'), plugin)) continue;
    let meta = null;
    for (const folder of ['.codebuddy-plugin', '.workbuddy-plugin']) meta ??= await readJson(join(plugin, folder, 'plugin.json'), read, 'plugin.json');
    for (const path of Array.isArray(meta?.skills) ? meta.skills.map(text).filter(Boolean) : []) {
      const folder = join(plugin, path);
      if (inside(plugin, folder) && (await lstatOrNull(folder))?.isDirectory()) await addSkill(read, root, folder);
    }
  }
}

async function readConnectors(read: OutsideRead, home: string): Promise<void> {
  const config = await readJson(join(home, 'mcp.json'), read, 'mcp.json');
  const servers = isRecord(config?.mcpServers) ? config.mcpServers : {};
  for (const [name, server] of Object.entries(servers)) {
    if (!isRecord(server)) continue;
    const url = text(server.url);
    const names = (key: string, value: unknown) => isRecord(value) ? Object.keys(value).map((one) => `${key} ${one}`) : [];
    read.connectors.push({ owner: 'WorkBuddy', name, where: url ? remoteWhere(url) : 'local MCP server (set up its command again)',
      fill: [...names('header', server.headers), ...names('env', server.env)] });
  }
}

export async function readWorkBuddy(osHome = homedir()): Promise<OutsideRead | null> {
  const root = join(osHome, '.workbuddy');
  if (!(await lstatOrNull(root))?.isDirectory()) return null;
  const read: OutsideRead = { skills: [], connectors: [], refused: [] };
  for (const home of [root, ...await lastUsedAccount(root)]) {
    for (const name of await folders(join(home, 'skills'))) await addSkill(read, root, join(home, 'skills', name));
    await readExpertSkills(read, root, home);
    await readConnectors(read, home);
  }
  return read;
}
