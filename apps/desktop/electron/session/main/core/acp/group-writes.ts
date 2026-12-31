import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, normalize, sep } from 'node:path';

const contains = (root: string, path: string) => root === path || path.startsWith(root + sep);
const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);

/** Only exact local mounts of this session's group. Never follow a redirected mount into another directory. */
export async function approvedGroupWrites(
  requested: readonly string[], mounted: readonly string[], project: string, home: string, hidden: readonly string[],
): Promise<string[]> {
  const roots = new Set(mounted.filter(path => isAbsolute(path) && path !== sep && normalize(path) === path));
  if (![...roots].some(root => contains(root, project))) return [];
  const accepted: string[] = [];
  for (const path of new Set(requested)) {
    if (!roots.has(path) || overlaps(path, project) || contains(path, home) || path.split(sep).some(s => s.startsWith('.'))) continue;
    const key = path.normalize().toLowerCase();
    if (hidden.some(folder => overlaps(key, folder.normalize().toLowerCase()))) continue;
    if (['/etc', '/private', '/var', '/usr', '/bin', '/sbin', '/dev', '/proc', '/sys', '/system', '/library', '/applications', '/root',
      home.toLowerCase() + '/library'].some(dir => contains(dir, key))) continue;
    try {
      if (await realpath(path) === path && (await stat(path)).isDirectory()) accepted.push(path);
    } catch {
      // A stale or detached mount contributes no permission.
    }
  }
  return accepted;
}
