import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/**
 * @@@session-outside-home - `sessionName` throws for a row this Gugu home cannot name. Every list of sessions takes its
 * names from the one listing source (session-row-readers.ts `listedSessionRows`), which leaves such rows out; only that
 * source and the reads of ONE session by id may call `sessionName`. A new list that calls it on raw rows would bring
 * back gugu#6055 (one row this home cannot name took down the session list and every new agent's start): it must go
 * through the listing source, so it is not added here. A new read by id is added here, with what makes it one row.
 */
const ALLOWED: Record<string, string> = {
  'apps/desktop/electron/session/main/core/sessions/session-row-readers.ts': 'the listing source itself',
  'apps/desktop/electron/session/main/core/sessions/utils.ts': 'mapSessionRowToSession: default title of one row read by id (lists pass theirs)',
  'apps/desktop/electron/session/main/core/sessions/orchestration/rows.ts': 'sessionMetadata: default title of one row read by id (lists pass theirs)',
  'apps/desktop/electron/session/main/core/session-timeline/service.ts': 'summaryOf default and the update result: one session by id',
  'apps/desktop/electron/session/main/core/sessions/renameSession.ts': 'renames one session by id',
  'apps/desktop/electron/session/main/core/sessions/fork-capture.ts': 'names a fork after its one parent',
  'apps/desktop/electron/session/main/core/sessions/orchestration/envelope.ts': 'the calling session, by id',
  'apps/desktop/electron/session/main/core/agent-hooks/notification.ts': 'one session by id, for its notification',
  'apps/desktop/electron/session/main/core/workspaces/workspace-bootstrap-service.ts': 'the one session a workspace is set up for',
};

const root = join(fileURLToPath(new URL('.', import.meta.url)), '../../../../../../..');
const importsSessionName = /import\s*\{[^}]*\bsessionName\b[^}]*\}\s*from\s*['"][^'"]*session-name['"]/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('dist')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx|mts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

it('only the listing source and reads of one session by id call sessionName', () => {
  const callers = [join(root, 'apps/desktop/electron'), join(root, 'apps/desktop/src'), join(root, 'packages')]
    .flatMap(sources)
    .filter((file) => importsSessionName.test(readFileSync(file, 'utf8')))
    .map((file) => relative(root, file))
    .sort();
  expect(callers).toEqual(Object.keys(ALLOWED).sort());
});
