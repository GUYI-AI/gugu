import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { directoryLinkType } from '@gugu/session-core/agents/plugins/helpers';

const disk: typeof fs = process.versions.electron ? createRequire(import.meta.url)('original-fs').promises : fs;

async function removeStaging(path: string): Promise<void> {
  const stat = await disk.lstat(path);
  if (stat.isDirectory()) {
    await disk.chmod(path, 0o700);
    for (const child of await disk.readdir(path)) {
      const next = join(path, child);
      if ((await disk.lstat(next)).isDirectory()) await removeStaging(next);
    }
  }
  await disk.rm(path, { recursive: true, force: true });
}

export async function publishImportedSkill(target: string, stage: (temporary: string) => Promise<void>): Promise<void> {
  const root = dirname(target);
  await disk.mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await disk.lstat(root)).isDirectory()) throw new Error('Managed skill root is not a directory');
  // A hidden complete tree plus an exclusive visible link gives atomic publication without overwriting
  // an existing target. Where it came from is recorded in the skill library (`recordImported`).
  const temporary = await disk.mkdtemp(join(root, '.gugu-skill-'));
  let published = false;
  try {
    await stage(temporary);
    // Windows: a junction (no privilege needed) and it must be absolute; elsewhere the relative link keeps the library movable.
    const linkTarget = process.platform === 'win32' ? temporary : basename(temporary);
    await disk.symlink(linkTarget, target, directoryLinkType(linkTarget));
    published = true;
  } finally {
    if (!published) await removeStaging(temporary);
  }
}

/** Imported skills were plain directories in earlier releases. Only follow links published inside this library. */
export async function importedSkillDirectory(target: string): Promise<string | null> {
  try {
    const entry = await disk.lstat(target);
    if (entry.isDirectory()) return target;
    if (!entry.isSymbolicLink()) return null;
    const root = dirname(target);
    const linked = resolve(root, await disk.readlink(target));
    if (dirname(linked) !== root || !basename(linked).startsWith('.gugu-skill-')) return null;
    return (await disk.lstat(linked)).isDirectory() ? linked : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return target;
    throw error;
  }
}
