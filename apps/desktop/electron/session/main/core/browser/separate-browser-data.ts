import { app } from 'electron';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Earlier builds could download a separate Chrome for web pages. Nothing opens it any more, but the downloaded browser and
 * its profiles, with the sign-ins saved in them, stay on the computers that used it until the person removes them.
 */
const directories = () => ['BrowserKernels', 'StandaloneBrowserProfiles'].map(name => path.join(app.getPath('userData'), name));

export async function hasSeparateBrowserData(): Promise<boolean> {
  // A cancelled download can leave its folder behind with nothing in it: that is nothing to remove.
  const found = await Promise.all(directories().map(directory => readdir(directory).then(entries => entries.length > 0, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  })));
  return found.includes(true);
}

export async function removeSeparateBrowserData(): Promise<void> {
  for (const directory of directories()) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
