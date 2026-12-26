import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { dataPath, homePath } from '@gugu/core/local/state/localData';
import { canonicalPath } from '@gugu/session-core/files';
import { KV } from '@main/db/kv';
import { log } from '@main/lib/logger';
import { BROUGHT_APP_SOURCES } from '../../../../../../shared/session-layout';

let listTold = false;
/** A list that cannot be read names none: older agents stay in the old sources, and the rest goes on. */
function broughtSources(data: string): string[] {
  const file = dataPath(data, 'app-sources', BROUGHT_APP_SOURCES);
  if (!existsSync(file)) return [];
  let list: unknown;
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { list = String(error); }
  if (Array.isArray(list)) return list as string[];
  if (!listTold) log.warn('App sources: the list of those that were brought cannot be read; sessions stay in the old ones', { file, list });
  listTold = true;
  return [];
}

/**
 * @@@moved-paths - What an account's data still names in the folders the window used, before each account had its own: the
 * App sources its sessions work in, the skills its settings are about. The window has copied those folders into the account
 * (account-process/window-data-carry.ts, account-home-carry.ts); the full paths are rewritten here, in the account's process,
 * at every start: what could not be copied before may be there now, and a path whose copy is not there stays as it is.
 * `only`: which of a folder are copies; the account may have its own App under the same id, and a path into the old one stays.
 * It goes with those two files.
 */
function movedFolders(): { from: string[]; to: string; only?: string[] }[] {
  const home = process.env.GUGU_HOME?.trim(), machine = process.env.GUGU_MACHINE_HOME?.trim();
  // Only a desktop's account process has the computer's home beside its own; its data folder is `accounts/<id>`.
  if (!home || !machine) return [];
  const data = app.getPath('userData');
  return [
    { from: dataPath(path.resolve(data, '..', '..'), 'app-sources'), to: dataPath(data, 'app-sources'), only: broughtSources(data) },
    { from: homePath(machine, 'skill-library'), to: homePath(home, 'skill-library') },
  ].map(({ from, ...rest }) => ({ from: [path.resolve(from), canonicalPath(from)], ...rest }));
}

/** Where a path of before is now; itself when it is none of them, or its copy is not there. A home reached through a link
 * has two spellings, and both are known here; the answer is spelled as the account's folder is given to its process. */
export function newPlaceOf(value: string): string {
  for (const { from, to, only } of movedFolders()) {
    for (const inside of from.map(folder => path.relative(folder, value))) {
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || only && !only.includes(inside.split(path.sep)[0]!)) continue;
      const now = path.join(to, inside);
      if (existsSync(now)) return now;
    }
  }
  return value;
}

type Row = { dir: string };
/** The skill library's switches, by a skill's real folder, and its lists, by the folder as it is spelled
 * (core/skill-library/service.ts): what is said of the copy itself wins. */
export async function moveSkillSettings(): Promise<void> {
  const store = new KV<{ enabled: Record<string, boolean>; folders: string[]; imported: Row[]; market: Row[] }>('skill-library');
  const enabled = (await store.get('enabled')) ?? {};
  const switches = Object.entries(enabled).filter(([dir]) => newPlaceOf(dir) !== dir)
    .map(([dir, on]) => [canonicalPath(newPlaceOf(dir)), on] as const).filter(([dir]) => !(dir in enabled));
  // The old switch stays: a copy an earlier version made can still be a link to the old folder, which it is named by.
  if (switches.length) await store.setOrThrow('enabled', { ...enabled, ...Object.fromEntries(switches) });
  const folders = (await store.get('folders')) ?? [];
  if (folders.some(dir => newPlaceOf(dir) !== dir)) await store.setOrThrow('folders', [...new Set(folders.map(newPlaceOf))]);
  for (const list of ['imported', 'market'] as const) {
    const rows = (await store.get(list)) ?? [];
    const kept = rows.filter(({ dir }) => newPlaceOf(dir) === dir);
    if (kept.length === rows.length) continue;
    const moved = rows.map(row => ({ ...row, dir: newPlaceOf(row.dir) })).filter(row => !kept.some(one => one.dir === row.dir));
    await store.setOrThrow(list, [...kept, ...moved]);
  }
}
