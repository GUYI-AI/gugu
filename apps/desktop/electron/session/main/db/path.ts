import { resolve } from 'node:path';
import { resolveDefaultDatabasePath } from './database-file';
import { sessionDataDir } from './session-data-dir';

interface ResolveDatabasePathOptions {
  userDataPath?: string;
}

export function resolveDatabasePath(options: ResolveDatabasePathOptions = {}): string {
  const explicitDbFile = process.env.GUGU_SESSION_DB_FILE?.trim();
  if (explicitDbFile) {
    return resolve(explicitDbFile);
  }

  return resolveDefaultDatabasePath(options.userDataPath ?? sessionDataDir());
}
