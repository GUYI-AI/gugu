import { beforeEach, expect, test, vi } from 'vitest';
import { fileReferenceOf } from './file-selection-reference';

const { localRootOf } = vi.hoisted(() => ({ localRootOf: vi.fn() }));
vi.mock('./app-workspace-location', () => ({ localRootOf }));

const workspace = 'session:11111111-1111-4111-8111-111111111111';
const here = { chat: null, folders: [] };

beforeEach(() => { localRootOf.mockReset().mockRejectedValue(Error('Workspace is not on this device')); });

test.each([
  '/scratch/sibling/report.md',
  String.raw`D:\Scratch\report.md`,
  'D:/Scratch/report.md',
  String.raw`\\workspace.example.test\share\report.md`,
])('keeps the absolute file selected in a session: %s', async (id) => {
  localRootOf.mockResolvedValue({ workspaceRoot: '/scratch/project' });
  expect(await fileReferenceOf({ workspace, id }, here)).toEqual({ name: 'report.md', target: id });
});

test('resolves a relative local file against its workspace', async () => {
  localRootOf.mockResolvedValue({ workspaceRoot: '/scratch/project' });
  expect(await fileReferenceOf({ workspace, id: 'docs/report.md' }, here))
    .toEqual({ name: 'report.md', target: '/scratch/project/docs/report.md' });
});

test('uses the mounted folder separator only for relative paths', async () => {
  const remote = { workspace, path: String.raw`D:\Workspace`, machine: 'Windows fixture', online: true };
  const context = { ...here, folders: [remote] };
  const absolute = String.raw`\\workspace.example.test\share\report.md`;
  expect(await fileReferenceOf({ workspace, id: absolute }, context))
    .toEqual({ name: 'report.md · Windows fixture', target: absolute });
  expect(await fileReferenceOf({ workspace, id: 'docs/report.md' }, context))
    .toEqual({ name: 'report.md · Windows fixture', target: String.raw`D:\Workspace\docs\report.md` });
});

test('an absolute id still needs a known workspace', async () => {
  localRootOf.mockRejectedValue(new Error('unknown workspace'));
  expect(await fileReferenceOf({ workspace, id: '/scratch/sibling/report.md' }, here)).toBeNull();
});
