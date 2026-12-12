import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createWorkspaceFileSystemController } from './file-system/controller';
const workspaceFileSystemController = createWorkspaceFileSystemController(async () => { throw new Error('Unexpected chat preview'); });

const workspace = vi.hoisted(() => ({ path: '' }));
vi.mock('electron', () => ({ protocol: { isProtocolHandled: () => false, handle: vi.fn() } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { on: () => () => undefined, emit: vi.fn() } }));
vi.mock('../projects/utils', () => ({ resolveWorkspace: (_project: string, id: string) => id === 'ws' ? { path: workspace.path, fileSystem: {} } : null }));

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it('an abort request removes staged replacement bytes and preserves the destination', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'gugu-upload-abort-')); roots.push(root);
  await writeFile(path.join(root, 'a.txt'), 'original');
  workspace.path = root;
  const request = { path: 'a.txt', uploadId: 'upload', offset: 0, data: Buffer.from('ab').toString('base64'), total: 4, final: false, expectedEtag: '*' };
  expect(await workspaceFileSystemController.writeChunk('p', 'ws', request)).toMatchObject({ success: true });
  expect(await workspaceFileSystemController.writeChunk('p', 'ws', { ...request, offset: 2, data: '', abort: true })).toMatchObject({ success: true, data: { received: 0 } });
  expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('original');
  expect(await readdir(root)).toEqual(['a.txt']);
  expect(await workspaceFileSystemController.writeChunk('p', 'ws', { ...request, offset: 2 })).toMatchObject({ success: false, error: { type: 'upload_lost' } });
});

it('a missing workspace cannot dispatch an abort for an active upload', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'gugu-upload-abort-')); roots.push(root);
  workspace.path = root;
  const request = { path: 'a.txt', uploadId: 'upload', offset: 0, data: Buffer.from('ab').toString('base64'), total: 4, final: false, expectedEtag: null };
  expect(await workspaceFileSystemController.writeChunk('p', 'ws', request)).toMatchObject({ success: true });
  expect(await workspaceFileSystemController.writeChunk('p', 'missing', { ...request, data: '', abort: true })).toMatchObject({ success: false, error: { type: 'not_found' } });
  expect(await workspaceFileSystemController.writeChunk('p', 'ws', { ...request, offset: 2, data: Buffer.from('cd').toString('base64'), final: true })).toMatchObject({ success: true });
  expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('abcd');
});
