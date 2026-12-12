import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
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

/**
 * Publish one imported skill at `target` (a folder in the library's imported root): `stage` fills a hidden folder beside
 * it, then an exclusive link makes it visible at once, never over an existing target (EEXIST). Where it came from is
 * recorded in the skill library (`recordImported`) by the caller.
 */
export async function publishImportedSkill(target: string, stage: (temporary: string) => Promise<void>): Promise<void> {
  const root = dirname(target);
  await disk.mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await disk.lstat(root)).isDirectory()) throw new Error('Managed skill root is not a directory');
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
