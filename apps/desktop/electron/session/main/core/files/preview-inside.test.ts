import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ protocol: { isProtocolHandled: () => false, handle: vi.fn() } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn(), on: vi.fn() } }));
const { createLocalPreview, handlePreviewRequest, releasePreview } = await import('./preview-protocol');

let root: string, project: string, preview: { url: string; previewId: string };
const get = async (name: string) => { const answer = await handlePreviewRequest(new Request(new URL(name, preview.url)), 'pane'); return [answer.status, await answer.text()]; };
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'preview-inside-')));
  project = join(root, 'project');
  await mkdir(join(project, 'site'), { recursive: true });
  await writeFile(join(root, 'secret'), 'key');
  await writeFile(join(project, 'a.css'), 'css');
  await writeFile(join(project, 'site/index.html'), '<p>page</p>');
  preview = createLocalPreview(project, join(project, 'site/index.html'))!;
});
afterEach(async () => { releasePreview(preview.previewId); await rm(root, { recursive: true, force: true }); });

it('a page of a project reads what is in it, through a link that stays in it too', async () => {
  await symlink('../a.css', join(project, 'site/b.css'));
  expect(await get('index.html')).toEqual([200, expect.stringContaining('page')]);
  expect(await get('../a.css')).toEqual([200, 'css']);
  expect(await get('b.css')).toEqual([200, 'css']);
  expect((await get('none.css'))[0]).toBe(404);
});

it('and no file elsewhere: neither by a link to it, nor by one to its folder', async () => {
  await symlink('../../secret', join(project, 'site/x'));
  await symlink(root, join(project, 'site/up'));
  expect(await get('x')).toEqual([403, 'forbidden']);
  expect(await get('up/secret')).toEqual([403, 'forbidden']);
});

it('a project reached through a link is still that project', async () => {
  await rename(project, join(root, 'real'));
  await symlink('real', project);
  expect(await get('../a.css')).toEqual([200, 'css']);
});
