// @@@moved-paths Full paths an account's data names in the folders the window used, once the account has its own copy.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/client', () => ({ get db() { return mocks.db; } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { KV } from '@main/db/kv';
import { log } from '@main/lib/logger';
import { canonicalPathMoves, migrateCanonicalPaths, migrateSessionOutputPaths } from './migrate-canonical-paths';
import { moveSkillSettings, newPlaceOf } from './moved-paths';

let fixture: Awaited<ReturnType<typeof openFixture>>;
let shared: string, account: string, machine: string, home: string;
const path = (table: string, id: string) => (fixture.sqlite.prepare(`SELECT path FROM ${table} WHERE id = ?`).get(id) as { path: string }).path;
/** The window put these in the account's App sources. */
const brought = (...ids: string[]) => writeFileSync(join(account, 'app-sources', '.brought.json'), JSON.stringify(ids));
const start = () => migrateCanonicalPaths(join(account, 'record.json'));
const skills = new KV<{ enabled: Record<string, boolean>; folders: string[]; imported: { dir: string; from: string }[]; market: { dir: string; id: string }[] }>('skill-library');

beforeEach(async () => {
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  shared = realpathSync(mkdtempSync(join(tmpdir(), 'gugu-moved-')));
  account = mocks.userData = join(shared, 'accounts', 'a');
  machine = join(shared, 'machine-home'); home = join(account, 'home');
  for (const dir of [join(shared, 'app-sources', 'notes', 'src'), join(shared, 'app-sources', 'left'), join(account, 'app-sources', 'notes', 'src')]) mkdirSync(dir, { recursive: true });
  brought('notes');
  vi.stubEnv('GUGU_HOME', home); vi.stubEnv('GUGU_MACHINE_HOME', machine);
  fixture.sqlite.exec(`
    INSERT INTO projects (id, name, path) VALUES ('notes', 'notes', '${join(shared, 'app-sources', 'notes')}'), ('left', 'left', '${join(shared, 'app-sources', 'left')}'), ('own', 'own', '${shared}');
    INSERT INTO workspaces (id, kind, location, type, path, key) VALUES ('ws', 'path', 'local', 'local', '${join(shared, 'app-sources', 'notes', 'src')}', 'k');
  `);
});
afterEach(() => { vi.unstubAllEnvs(); fixture.close(); rmSync(shared, { recursive: true, force: true }); });

it('an old session works in the account\'s copy of the App\'s source, and what it opened is there', async () => {
  const outputs = new KV<Record<string, { kind: 'file'; path: string }[]>>('session-outputs');
  await outputs.setOrThrow('s', [{ kind: 'file', path: join(shared, 'app-sources', 'notes', 'src', 'a.ts') }]);
  await migrateSessionOutputPaths(start().moved);
  expect(path('projects', 'notes')).toBe(join(account, 'app-sources', 'notes'));
  expect(path('workspaces', 'ws')).toBe(join(account, 'app-sources', 'notes', 'src'));
  expect(await outputs.get('s')).toEqual([{ kind: 'file', path: join(account, 'app-sources', 'notes', 'src', 'a.ts') }]);
  expect(path('projects', 'own')).toBe(shared);
  expect(start().moved).toEqual([]);
});

it('a source not copied yet stays where it is until it is', () => {
  start();
  expect(path('projects', 'left')).toBe(join(shared, 'app-sources', 'left'));
  mkdirSync(join(account, 'app-sources', 'left')); brought('notes', 'left');
  start();
  expect(path('projects', 'left')).toBe(join(account, 'app-sources', 'left'));
});

it('where the account had its own source of the App, an old session stays in the one it worked in', async () => {
  for (const [root, text] of [[shared, 'the old agent\'s'], [account, 'another App']] as const) writeFileSync(join(root, 'app-sources', 'notes', 'src', 'a.ts'), text);
  mkdirSync(join(account, 'app-sources', 'left')); brought('left');
  expect(canonicalPathMoves().map(({ id }) => id)).toEqual(['left']);
  start();
  expect(readFileSync(join(path('workspaces', 'ws'), 'a.ts'), 'utf8')).toBe('the old agent\'s');
  expect(path('projects', 'notes')).toBe(join(shared, 'app-sources', 'notes'));
  expect(path('projects', 'left')).toBe(join(account, 'app-sources', 'left'));
});

it.each(['["no', '5', 'null'])('a list that cannot be read (%s) names none, is said once, and the rest goes on', async (damaged) => {
  vi.mocked(log.warn).mockClear(); vi.resetModules();
  const fresh = await import('./moved-paths');
  writeFileSync(join(account, 'app-sources', '.brought.json'), damaged);
  const [old, now] = [machine, home].map(root => join(root, 'skill-library', 'market', 'pdf')) as [string, string];
  for (const dir of [old, now]) mkdirSync(dir, { recursive: true });
  const source = join(shared, 'app-sources', 'notes');
  expect([source, source, old].map(fresh.newPlaceOf)).toEqual([source, source, now]);
  expect(log.warn).toHaveBeenCalledOnce();
});

it('a window that runs its accounts itself, or a server, rewrites nothing', () => {
  vi.stubEnv('GUGU_MACHINE_HOME', '');
  expect(start()).toEqual({ moved: [], conflicts: [] });
  expect(newPlaceOf(join(machine, 'skill-library', 'market', 'pdf'))).toBe(join(machine, 'skill-library', 'market', 'pdf'));
});

it('skills keep their switches and where they came from; what was said of the copy itself wins', async () => {
  const [old, now] = [join(machine, 'skill-library'), join(home, 'skill-library')];
  for (const root of [old, now]) for (const dir of ['market/pdf', 'market/word', 'imported/x']) mkdirSync(join(root, dir), { recursive: true });
  await skills.setOrThrow('enabled', { [join(old, 'market/pdf')]: false, [join(old, 'market/word')]: false, [join(now, 'market/word')]: true, '/elsewhere': false });
  await skills.setOrThrow('folders', ['/elsewhere', join(shared, 'app-sources', 'notes')]);
  await skills.setOrThrow('imported', [{ dir: join(old, 'imported/x'), from: 'grok' }]);
  await skills.setOrThrow('market', [{ dir: join(old, 'market/pdf'), id: 'pdf' }, { dir: join(old, 'market/word'), id: 'old' }, { dir: join(now, 'market/word'), id: 'new' }]);
  await moveSkillSettings();
  const after = async () => [await skills.get('enabled'), await skills.get('folders'), await skills.get('imported'), await skills.get('market')];
  const first = await after();
  expect(first[0]).toMatchObject({ [join(now, 'market/pdf')]: false, [join(now, 'market/word')]: true, '/elsewhere': false });
  expect(first.slice(1)).toEqual([
    ['/elsewhere', join(account, 'app-sources', 'notes')],
    [{ dir: join(now, 'imported/x'), from: 'grok' }],
    [{ dir: join(now, 'market/word'), id: 'new' }, { dir: join(now, 'market/pdf'), id: 'pdf' }],
  ]);
  await moveSkillSettings();
  expect(await after()).toEqual(first);
});

it.each(['the computer\'s home', 'the account\'s folder', 'both'])('with %s reached through a link: the switches by the real folder, the lists as it is spelled', async (which) => {
  const link = (folder: string) => { symlinkSync(folder, `${folder}-link`, 'junction'); return `${folder}-link`; };
  mkdirSync(machine);
  const oldHome = which === 'the account\'s folder' ? machine : link(machine);
  const newHome = which === 'the computer\'s home' ? home : join(link(account), 'home');
  if (newHome !== home) mocks.userData = `${account}-link`;
  vi.stubEnv('GUGU_HOME', newHome); vi.stubEnv('GUGU_MACHINE_HOME', oldHome);
  for (const root of [machine, home]) for (const dir of ['market/pdf', 'imported/x']) mkdirSync(join(root, 'skill-library', dir), { recursive: true });
  const at = (root: string, dir: string) => join(root, 'skill-library', dir);
  await skills.setOrThrow('enabled', { [at(machine, 'market/pdf')]: false });
  await skills.setOrThrow('market', [{ dir: at(oldHome, 'market/pdf'), id: 'pdf' }]);
  await skills.setOrThrow('imported', [{ dir: at(oldHome, 'imported/x'), from: 'grok' }]);
  await moveSkillSettings();
  expect(await skills.get('enabled')).toMatchObject({ [at(home, 'market/pdf')]: false });
  expect(await skills.get('market')).toEqual([{ dir: at(newHome, 'market/pdf'), id: 'pdf' }]);
  expect(await skills.get('imported')).toEqual([{ dir: at(newHome, 'imported/x'), from: 'grok' }]);
});
