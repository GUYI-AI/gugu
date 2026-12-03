import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  GROK_EXPORT_FILE, GROK_EXPORT_MAX_CHARS, GrokExportError, parseGrokExport,
} from '@shared/core/session-import/grok-export';
import { listOrEmpty, lstatOrNull, readPlainFile, remoteWhere, sha256, skillFile, type OutsideRead } from './outside-read';

/** Where the Grok Bot desktop app keeps its data; only checked to exist, never read. */
const APP_FOLDERS = [['Library', 'Application Support', 'Grok Bot'], ['AppData', 'Roaming', 'Grok Bot'], ['.config', 'Grok Bot']];
const MAX_EXPORT_FILES = 20;

/**
 * Grok Bot keeps a Bot in its own cloud account; the Bot writes its export into Downloads when sent GROK_EXPORT_PROMPT
 * (grok-export.ts). Each skill there becomes a skill, each app a line of the reconnect guide. Null when there is neither
 * an export nor the app on this computer.
 */
export async function readGrokBot(home = homedir()): Promise<OutsideRead | null> {
  const downloads = join(home, 'Downloads');
  const files = [];
  for (const name of await listOrEmpty(downloads)) {
    if (!GROK_EXPORT_FILE.test(name)) continue;
    const stat = await lstatOrNull(join(downloads, name));
    if (stat?.isFile()) files.push({ name, modified: stat.mtimeMs });
  }
  const app = (await Promise.all(APP_FOLDERS.map((parts) => lstatOrNull(join(home, ...parts))))).some((stat) => stat?.isDirectory());
  if (!files.length && !app) return null;
  const read: OutsideRead = { skills: [], connectors: [], refused: [] };
  const skills = new Set<string>(), connectors = new Set<string>();
  // Newest first: a skill or app in several exports comes from the latest one.
  for (const file of files.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name)).slice(0, MAX_EXPORT_FILES)) {
    const path = join(downloads, file.name);
    const bytes = await readPlainFile(path, GROK_EXPORT_MAX_CHARS);
    if (!bytes) { read.refused.push(`grok-export-unreadable:${file.name}`); continue; }
    let bots;
    try { bots = parseGrokExport(bytes.toString('utf8')); }
    catch (error) {
      read.refused.push(`${error instanceof GrokExportError && error.code === 'credentials' ? 'grok-export-credentials' : 'grok-export-unreadable'}:${file.name}`);
      continue;
    }
    for (const bot of bots) {
      for (const skill of bot.skills) {
        const key = sha256(JSON.stringify([bot.name.toLowerCase(), skill.name.toLowerCase()]));
        if (skills.has(key)) continue;
        skills.add(key);
        const description = skill.description || skill.instructions.split('\n').find((line) => line.trim())!.replace(/^#+\s*/, '').trim();
        read.skills.push({ key, name: skill.name, from: path,
          files: new Map([['SKILL.md', skillFile(skill.name, description, skill.instructions)]]) });
      }
      for (const app of bot.apps) {
        const key = JSON.stringify([bot.name.toLowerCase(), app.name.toLowerCase()]);
        if (connectors.has(key)) continue;
        connectors.add(key);
        read.connectors.push({ owner: bot.name, name: app.name, where: remoteWhere(app.mcpUrl), fill: app.headerNames.map((name) => `header ${name}`) });
      }
    }
  }
  return read;
}
