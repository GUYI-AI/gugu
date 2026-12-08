// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HostedPreviewFile } from '@/components/chat/MessageFilePreview';

// owner 2026-11-09: a PDF overwritten on a Gugu server kept showing the old pages until its tab was closed.
const h = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  return {
    listeners,
    watchDirectory: vi.fn(async () => ({ success: true, data: { leaseId: 'lease-1' } })),
    releaseDirectoryWatch: vi.fn(async () => {}),
    downloadSessionFile: vi.fn(),
    source: null as HostedPreviewFile['source'] | null,
  };
});

vi.mock('../workspace-backend/workspace-backend', () => ({
  workspaceBackend: () => ({ elsewhere: true }),
  workspaceEvents: { on: (_channel: unknown, listener: (event: unknown) => void) => { h.listeners.add(listener); return () => h.listeners.delete(listener); } },
  workspaceRpc: () => ({ files: { watchDirectory: h.watchDirectory, releaseDirectoryWatch: h.releaseDirectoryWatch } }),
}));
vi.mock('@/components/chat/MessageFilePreview', () => ({
  MessageFilePreview: ({ file }: { file: HostedPreviewFile }) => { h.source = file.source; return <div data-key={file.source.key} />; },
}));
vi.mock('../stores/open-file-in-file-editor', () => ({ openPathWithFailureToast: vi.fn() }));
vi.mock('../stores/session-selectors', () => ({ getSessionView: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: {} }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/features/remote-hosts/workspace/remote-file-actions', () => ({ downloadSessionFile: h.downloadSessionFile }));
vi.mock('@renderer/lib/editor/cite-into-conversation', () => ({ citeIntoConversation: vi.fn() }));
vi.mock('./file-view-kinds', () => ({ FOLDER_APP_FILE_TAB: 'folder', openFolderInTab: vi.fn() }));

import { WorkspaceFileView } from './workspace-file-view';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.listeners.clear();
  h.watchDirectory.mockClear();
  h.releaseDirectoryWatch.mockClear();
  h.downloadSessionFile.mockClear();
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const draw = (inWorkspace: boolean, absolutePath = '/home/task/hw1.pdf') => act(() => root.render(
  <WorkspaceFileView projectId="p" workspaceId="w" path={absolutePath} absolutePath={absolutePath} inWorkspace={inWorkspace} onClose={() => {}} />
));

it('watches the directory of the file it shows, reads it again when it changes there, and lets the watch go when closed', async () => {
  await draw(true);
  expect(h.watchDirectory.mock.calls).toEqual([['p', 'w', '/home/task']]);
  const before = container.querySelector('[data-key]')!.getAttribute('data-key');

  await act(async () => { for (const listener of h.listeners) listener({ workspaceId: 'w', update: { kind: 'changes', changes: [{ kind: 'update', path: '/home/task/hw1.pdf' }] } }); });
  expect(container.querySelector('[data-key]')!.getAttribute('data-key')).not.toBe(before);

  await act(async () => root.unmount());
  root = createRoot(container);
  await vi.waitFor(() => expect(h.releaseDirectoryWatch.mock.calls).toEqual([['p', 'w', 'lease-1']]));
});

it('watches nothing for a file outside the workspace: no change feed carries it', async () => {
  await draw(false);
  expect(h.watchDirectory).not.toHaveBeenCalled();
});

it('watches the folder of a Windows path, not the path cut by one character', async () => {
  await draw(true, 'C:\\Users\\me\\task\\hw1.pdf');
  expect(h.watchDirectory.mock.calls).toEqual([['p', 'w', 'C:\\Users\\me\\task']]);
});

it('names a selection\'s file by its path on its machine, in the session\'s conversation; a project folder has none', async () => {
  await act(async () => root.render(<WorkspaceFileView projectId="p" workspaceId="w" sessionId="file-cite-owner"
    path="src/example.ts" absolutePath="/home/task/src/example.ts" inWorkspace onClose={() => {}} />));
  expect(h.source?.selectable).toMatchObject({ conversation: { kind: 'session', sessionId: 'file-cite-owner' }, file: { name: 'example.ts', target: '/home/task/src/example.ts' }, sends: true });
  await act(async () => root.render(<WorkspaceFileView projectId="p" workspaceId="w"
    path="src/example.ts" absolutePath="/home/task/src/example.ts" inWorkspace onClose={() => {}} />));
  expect(h.source?.selectable?.conversation).toBeNull();
});

it('invalidates the preview on a workspace resync and ignores unrelated file changes', async () => {
  await draw(true);
  const before = h.source?.key;
  expect(before).toBe('w:/home/task/hw1.pdf@0');
  await act(async () => {
    for (const listener of h.listeners) {
      listener({ workspaceId: 'other', update: { kind: 'resync' } });
      listener({ workspaceId: 'w', update: { kind: 'changes', changes: [{ kind: 'update', path: '/home/task/other.pdf' }] } });
    }
  });
  expect(h.source?.key).toBe(before);
  await act(async () => {
    for (const listener of h.listeners) listener({ workspaceId: 'w', update: { kind: 'resync' } });
  });
  expect(h.source?.key).not.toBe(before);
});

it('downloads a remote session file outside the workspace using its absolute path', async () => {
  await act(async () => root.render(<WorkspaceFileView projectId="p" workspaceId="w" sessionId="preview-session"
    path="notes.pdf" absolutePath="/elsewhere/notes.pdf" inWorkspace={false} onClose={() => {}} />));
  const source = h.source;
  expect(source?.openExternal).toBeUndefined();
  expect(source?.openIn).toBeUndefined();
  expect(source?.download).toBeDefined();
  source?.download?.();
  expect(h.downloadSessionFile).toHaveBeenCalledExactlyOnceWith('preview-session', '/elsewhere/notes.pdf', 'notes.pdf');
});

it('offers editing a page only for a file in the working copy: one outside it is only read', async () => {
  await act(async () => root.render(<WorkspaceFileView projectId="p" workspaceId="w" sessionId="s"
    path="report.html" absolutePath="/home/task/report.html" inWorkspace onClose={() => {}} />));
  expect(h.source?.edit).toBeDefined();
  await act(async () => root.render(<WorkspaceFileView projectId="p" workspaceId="w" sessionId="s"
    path="/home/me/.gugu/file-store/sha/report.html" absolutePath="/home/me/.gugu/file-store/sha/report.html" inWorkspace={false} onClose={() => {}} />));
  expect(h.source?.edit).toBeUndefined();
});
