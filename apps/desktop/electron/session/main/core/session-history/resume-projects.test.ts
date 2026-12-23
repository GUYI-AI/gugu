import nodePath from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionHistoryDirectoryRow } from '@shared/core/session-history/session-history';
import type { LocalSessionRow, LocalSessionTurn } from '@shared/core/session-import/session-import';

vi.mock('./list-session-history', () => ({ listSessionHistoryDirectories: vi.fn() }));
vi.mock('@main/core/session-import/host-source', () => ({ hasLocalSessionSource: () => false, getLocalSessionSource: vi.fn() }));
vi.mock('@main/core/session-import/codex-task-process', () => ({ readCodexTasks: vi.fn() }));
vi.mock('@main/app/app-shutdown', () => ({ appShutdownSignal: new AbortController().signal }));
vi.mock('@main/core/projects/app-kept-directory', () => ({ isAppKeptDirectory: () => false }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
const { resumeProjects, listResumeProjects } = await import('./resume-projects');

const user = (content: string): LocalSessionTurn => ({ role: 'user', content, createdAt: null });
const agent = (content: string): LocalSessionTurn => ({ role: 'assistant', content, createdAt: null });

function session(id: string, cwd: string | null, updatedAt = 1): LocalSessionRow {
  return { engine: 'claude-code', providerSessionId: id, title: `title of ${id}`, cwd, filePath: `/records/${id}.jsonl`, updatedAt, sizeBytes: 1 };
}
function folder(directory: string | null, sessions: LocalSessionRow[], sessionCount = sessions.length) {
  return { directory, sessionCount, sessions: sessions.map((local) => ({ local })) } as SessionHistoryDirectoryRow;
}

describe('resumeProjects', () => {
  let rows: SessionHistoryDirectoryRow[];
  let gone: Set<string>;
  let said: Record<string, { head: LocalSessionTurn[]; tail: LocalSessionTurn[] } | Error>;
  let notImportable: Set<string>;
  const list = vi.fn();
  const preview = vi.fn();
  const ask = (limit = 3, path: typeof nodePath.posix = nodePath.posix) => resumeProjects({ limit }, {
    path, list, preview,
    isImportable: async ({ providerSessionId }) => !notImportable.has(providerSessionId),
    isDirectory: async (at) => !gone.has(at),
    isPassing: (at) => at === '/Users/me' || at.startsWith('/passing/'),
  });
  beforeEach(() => {
    rows = []; gone = new Set(); notImportable = new Set(); said = {};
    list.mockReset().mockImplementation(async () => ({ rows, local: { pending: 7 } }));
    preview.mockReset().mockImplementation(async ({ providerSessionId }: LocalSessionRow) => {
      const one = said[providerSessionId] ?? { head: [user(`words of ${providerSessionId}`)], tail: [] };
      if (one instanceof Error) throw one;
      return one;
    });
  });

  it('gives each folder once, in the order listed, with its newest session and how many it holds', async () => {
    rows = [folder('/work/site', [session('new', '/work/site/web', 9), session('old', '/work/site', 5)], 15), folder('/work/paper', [session('p', '/work/paper', 3)])];
    const page = await ask();
    expect(page.pending).toBe(7);
    expect(page.projects).toEqual([
      { directory: '/work/site', name: 'site', updatedAt: 9, lastPrompt: 'words of new', lastReply: null, sessionCount: 15, session: session('new', '/work/site/web', 9) },
      { directory: '/work/paper', name: 'paper', updatedAt: 3, lastPrompt: 'words of p', lastReply: null, sessionCount: 1, session: session('p', '/work/paper', 3) },
    ]);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: 'not-imported', sort: 'updated' }));
  });

  it('leaves out what is not a project: no folder, Gugu tasks, the disk root, home, temporary, deleted', async () => {
    gone.add('/work/deleted');
    rows = [null, 'gugu:task-home', '/', '/Users/me', '/passing/x', '/work/deleted', 'relative/dir', '/work/kept'].map((at, i) => folder(at, [session(`s${i}`, at)]));
    expect((await ask()).projects.map(({ directory }) => directory)).toEqual(['/work/kept']);
  });

  it('goes to the next session when one cannot be gone on with, and passes over a folder with none', async () => {
    gone.add('/work/site/removed');
    said.broken = new Error('transcript-empty');
    notImportable.add('archived');
    rows = [
      folder('/work/site', [session('moved', '/work/site/removed'), session('archived', '/work/site'), session('good', '/work/site')]),
      folder('/work/none', [session('broken', '/work/none')]),
    ];
    expect((await ask()).projects.map(({ session: one }) => one.providerSessionId)).toEqual(['good']);
  });

  it('says the last thing the person said, on one line, without bare commands', async () => {
    said.s = { head: [user('first')], tail: [user('the menu is done,\n\n  shops next'), agent('ok'), user('/compact')] };
    said.none = { head: [agent('hello')], tail: [] };
    said.long = { head: [user('咖'.repeat(200))], tail: [] };
    rows = [folder('/w/a', [session('s', '/w/a')]), folder('/w/b', [session('none', '/w/b')]), folder('/w/c', [session('long', '/w/c')])];
    const { projects } = await ask();
    expect(projects.map(({ lastPrompt }) => lastPrompt)).toEqual(['the menu is done, shops next', 'title of none', `${'咖'.repeat(160)}…`]);
    expect(projects.map(({ lastReply }) => lastReply)).toEqual(['ok', 'hello', null]);
  });

  it('says a reply in plain words: no link targets, marks, table rules or drawn blocks', async () => {
    said.s = { head: [user('改 `index.html` 里的价格表')], tail: [agent([
      '## 结果', '已将 [index.html](/Users/me/my site/index.html) 改成 **三档**。',
      '```html-render', '<div>chart</div>', '```', '- 中杯、大杯', '| 美式 | 18 |', '|---|---|',
    ].join('\n'))] };
    rows = [folder('/w/a', [session('s', '/w/a')])];
    const [project] = (await ask()).projects;
    expect([project.lastPrompt, project.lastReply]).toEqual(['改 index.html 里的价格表', '结果 已将 index.html 改成 三档。 中杯、大杯 美式 18']);
  });

  it('stops reading at the number asked for', async () => {
    rows = Array.from({ length: 10 }, (_, i) => folder(`/w/${i}`, [session(`s${i}`, `/w/${i}`)]));
    expect((await ask(2)).projects).toHaveLength(2);
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it('names Windows folders, and leaves out a drive root', async () => {
    rows = [folder('C:\\', [session('root', 'C:\\')]), folder('D:\\work\\销售复盘', [session('w', 'D:\\work\\销售复盘')])];
    expect((await ask(3, nodePath.win32 as typeof nodePath.posix)).projects.map(({ name }) => name)).toEqual(['销售复盘']);
  });

  it('has nothing to offer on a host without transcripts', async () => {
    expect(await listResumeProjects({ limit: 3 })).toEqual({ projects: [], pending: 0 });
  });
});
