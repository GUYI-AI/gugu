import { resolveDefaultDatabasePath } from './database-file';
import { sessionDataDir } from './session-data-dir';

interface ResolveDatabasePathOptions {
  userDataPath?: string;
}

// The app's session database is always the one in its session data directory, opened under that directory's lock
// (session-data-dir.ts); there is no override that opens another file around it. Node tests point this at a scratch file
// in session-tooling/vitest-node-setup.ts; a scratch dev instance gets its own userData (session-docs/risky-areas/database.md).
export function resolveDatabasePath(options: ResolveDatabasePathOptions = {}): string {
  return resolveDefaultDatabasePath(options.userDataPath ?? sessionDataDir());
}
