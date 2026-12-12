import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { StandaloneKernelInstallation } from './standalone-kernel-installer';

const RECORD = 'installation.json';
const recordSchema = z.object({
  version: z.string().min(1), revision: z.string().regex(/^\d+$/),
  installedBytes: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  directory: z.string().min(1), executablePath: z.string().min(1),
});

async function validate(root: string, record: unknown): Promise<StandaloneKernelInstallation> {
  const item = recordSchema.parse(record);
  const directory = path.join(root, 'chromium-' + item.revision);
  const marker = path.join(directory, 'INSTALLATION_COMPLETE');
  if (path.resolve(item.directory) !== directory || !path.isAbsolute(item.directory) || !path.isAbsolute(item.executablePath)
    || !path.resolve(item.executablePath).startsWith(directory + path.sep)
    || !(await lstat(directory)).isDirectory() || !(await lstat(marker)).isFile()
    || !(await lstat(item.executablePath)).isFile()
    || !(await realpath(item.executablePath)).startsWith(await realpath(directory) + path.sep)) {
    throw new Error('Unexpected browser installation path');
  }
  await access(item.executablePath, constants.X_OK);
  // 0.4.5 wrote an empty marker. Newer installers include the archive receipt.
  const receipt = await readFile(marker, 'utf8');
  if (receipt) {
    const pin = JSON.parse(receipt);
    if (pin?.revision !== item.revision || pin?.sha256 !== item.sha256 || pin?.browserVersion !== item.version) {
      throw new Error('Browser installation receipt mismatch');
    }
  }
  return item;
}

export async function readInstallation(root: string): Promise<StandaloneKernelInstallation | null> {
  const raw = await readFile(path.join(root, RECORD), 'utf8').catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  return raw === null ? null : validate(root, JSON.parse(raw));
}

export async function publishInstallation(root: string, installation: StandaloneKernelInstallation): Promise<void> {
  const validated = await validate(root, installation);
  const temporary = path.join(root, RECORD + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(validated), { flag: 'wx', mode: 0o600, flush: true });
    await rename(temporary, path.join(root, RECORD));
  } finally { await rm(temporary, { force: true }); }
}

/** Browser Use's .lock protocol, including when the App has since been removed.
 * Publish a complete decimal PID and serialize dead-owner takeover with its installer. */
async function lockRemoval(root: string): Promise<() => Promise<void>> {
  const lock = path.join(root, '.lock');
  const candidate = path.join(root, '.claim-' + randomUUID());
  const busy = new Error('Browser installation folder is busy');
  await writeFile(candidate, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    const own = await lstat(candidate, { bigint: true });
    try { await link(candidate, lock); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const guard = lock + '.reaping';
      await mkdir(guard);
      try {
        const owner = await readFile(lock, 'utf8');
        if (!/^[1-9]\d*$/.test(owner) || !Number.isSafeInteger(Number(owner))) throw busy;
        let dead = false;
        try { process.kill(Number(owner), 0); }
        catch (error) { dead = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
        if (!dead) throw busy;
        await unlink(lock);
        await link(candidate, lock);
      } finally { await rmdir(guard); }
    }
    return async () => {
      const current = await lstat(lock, { bigint: true });
      if (own.dev !== current.dev || own.ino !== current.ino) throw busy;
      await unlink(lock);
    };
  } finally { await unlink(candidate); }
}

export async function removeInstallation(root: string, selectBuiltin: () => Promise<void>): Promise<void> {
  await mkdir(root, { recursive: true });
  const unlock = await lockRemoval(root);
  try {
    await selectBuiltin();
    for (const name of await readdir(root)) {
      if (/^chromium-\d+$/.test(name) || name.startsWith('.staging-') || /^installation\.json\.[\w-]+\.tmp$/.test(name)) {
        await rm(path.join(root, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    }
    await rm(path.join(root, RECORD), { force: true });
  } finally { await unlock(); }
}
