import { basename, join } from 'node:path';
import { app } from 'electron';

// A bare name can open in the app's data folder on Windows. Ignore any directories in the suggested name.
export function defaultDownloadPath(name: string): string {
  return join(app.getPath('downloads'), basename(name));
}
