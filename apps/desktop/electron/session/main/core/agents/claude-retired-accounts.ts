import { execFile } from '@gugu/core/local/childProcess';
import { createHash } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

/**
 * Earlier builds kept a copy of every Claude account's sign-in under `harness-connections/claude` and moved them in and out
 * of Claude's root. Those copies are idle: the one in use is in the root itself. They are deleted, with their keychain
 * items; a folder's older conversations stay. Returns why each keychain item that may still be there was not deleted,
 * in words that carry nothing of the failure itself.
 */
export async function retireClaudeAccounts(
  directory: string,
  platform: NodeJS.Platform = process.platform,
  security: (args: string[]) => Promise<unknown> = (args) => promisify(execFile)('/usr/bin/security', args, { timeout: 10_000 }),
): Promise<string[]> {
  const left: string[] = [];
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  for (const name of names) {
    const root = join(directory, name, '.claude');
    if (name === 'unrecognized-sign-ins' || name.endsWith('.json')) {
      await rm(join(directory, name), { recursive: true, force: true });
      continue;
    }
    if (platform === 'darwin') {
      const service = `Claude Code-credentials-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`;
      await security(['delete-generic-password', '-s', service]).catch((error: { code?: unknown; killed?: boolean }) => {
        // Exit 44: there is no such item. Anything else, such as a locked keychain, may have left it.
        if (error.code !== 44) left.push(typeof error.code === 'number' ? `exit ${error.code}` : error.killed ? 'timed out' : 'did not run');
      });
    }
    await rm(join(root, '.credentials.json'), { force: true });
  }
  return left;
}
