import { existsSync, renameSync, rmSync } from 'node:fs';

/**
 * @@@publish-program - A folder in the computer's home is every account's: each process installs into a folder of its own
 * and renames it into place. A complete copy already there is kept, since another account may be running its programs;
 * only an incomplete one is removed.
 */
export function publishProgram(staging: string, dir: string, complete: () => boolean): void {
  try {
    renameSync(staging, dir);
    return;
  } catch (error) {
    if (complete()) return;
    if (!existsSync(dir)) throw error;
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
}
