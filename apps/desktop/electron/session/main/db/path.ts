import { resolve } from 'node:path';
import { resolveDefaultDatabasePath } from './database-file';
import { sessionDataDir } from './session-data-dir';

interface ResolveDatabasePathOptions {
  userDataPath?: string;
}

export function resolveDatabasePath(options: ResolveDatabasePathOptions = {}): string {
  const explicitDbFile = process.env.GUGU_SESSION_DB_FILE?.trim();
  if (explicitDbFile) {
    // The window in this mode and the account processes it starts (they inherit the flag) never share one file.
    if (process.env.GUGU_ACCOUNT_PROCESS_MODE === '1') throw new Error('GUGU_SESSION_DB_FILE is one file for every account; accounts in their own processes each open their own');
    return resolve(explicitDbFile);
  }

  return resolveDefaultDatabasePath(options.userDataPath ?? sessionDataDir());
}
