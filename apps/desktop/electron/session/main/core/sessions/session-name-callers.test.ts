import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/**
 * @@@session-outside-home - `sessionName` throws for a row this Gugu home cannot name. Every list of sessions takes its
 * names from the one listing source (session-row-readers.ts `listedSessionRows`), which leaves such rows out; only that
 * source and the reads of ONE session by id may call `sessionName`; the row mappers take the name from their caller.
 * A new list that names raw rows would bring back gugu#6055 (one row this home cannot name took down the session list
 * and every new agent's start): it goes through the listing source, so it is not added here. A new read by id is added
 * here, with what makes it one row. Imports are resolved to session-name.ts, in every form (named, namespace, re-export).
 */
const ALLOWED: Record<string, string> = {
  'apps/desktop/electron/session/main/core/sessions/session-row-readers.ts': 'the listing source itself',
  'apps/desktop/electron/session/main/core/session-timeline/service.ts': 'the summary of one session by id',
  'apps/desktop/electron/session/main/core/session-timeline/create-session.ts': 'the session it just created',
  'apps/desktop/electron/session/main/core/sessions/session-life-creation.ts': 'the session it just created',
  'apps/desktop/electron/session/main/core/sessions/session-born.ts': 'the one session just born',
  'apps/desktop/electron/session/main/core/sessions/archiveSession.ts': 'the one session it restored',
  'apps/desktop/electron/session/main/core/sessions/renameSession.ts': 'renames one session by id',
  'apps/desktop/electron/session/main/core/sessions/fork-session.ts': 'the one source of a fork',
  'apps/desktop/electron/session/main/core/sessions/fork-capture.ts': 'names a fork after its one parent',
  'apps/desktop/electron/session/main/core/sessions/orchestration/envelope.ts': 'the calling session, by id',
  'apps/desktop/electron/session/main/core/sessions/orchestration/spawn-actions.ts': 'the caller and the one session it spawned',
  'apps/desktop/electron/session/main/core/sessions/orchestration/target-actions.ts': 'sessions named by id (get_many fails an unnamed one as its own item)',
  'apps/desktop/electron/session/main/core/search/search-service.ts': 'the one session a rename event names',
  'apps/desktop/electron/session/main/core/agent-hooks/notification.ts': 'one session by id, for its notification',
  'apps/desktop/electron/session/main/core/workspaces/workspace-bootstrap-service.ts': 'the one session a workspace is set up for',
};

const root = join(fileURLToPath(new URL('.', import.meta.url)), '../../../../../../..');
const target = join(root, 'apps/desktop/electron/session/main/core/sessions/session-name');
const mainAlias = join(root, 'apps/desktop/electron/session/main');
// Every import or re-export statement: its clause and the module it names.
const statements = /\b(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+['"]([^'"]+)['"]/g;

/** Whether a module statement in `file` names session-name.ts, by relative path or the @main alias. */
function namesTarget(file: string, specifier: string): boolean {
  const resolved = specifier.startsWith('@main/') ? join(mainAlias, specifier.slice('@main/'.length))
    : specifier.startsWith('.') ? join(dirname(file), specifier) : null;
  return resolved?.replace(/\.(ts|js)$/, '') === target;
}

/** A module that can call sessionName: a named import or re-export of it, or the whole module (import * as, export *). */
function callsSessionName(file: string): boolean {
  for (const [, typeOnly, clause, specifier] of readFileSync(file, 'utf8').matchAll(statements)) {
    if (typeOnly || !namesTarget(file, specifier!)) continue;
    if (/\*/.test(clause!) || /\{[^}]*\bsessionName\b(?!\s*:)[^}]*\}/.test(clause!)) return true;
  }
  return false;
}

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
    .filter(callsSessionName)
    .map((file) => relative(root, file))
    .sort();
  expect(callers).toEqual(Object.keys(ALLOWED).sort());
});
