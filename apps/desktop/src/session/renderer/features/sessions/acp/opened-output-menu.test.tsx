// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LinkFilePlace } from '@/components/chat/messageLink';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { useOpenedOutputMenu } from './opened-output-menu';

// @@@menu-target: a file's 「Open with ▾」 holds what its click cannot do. Where that is only Copy path (a task on another
// computer; a file outside home and the working copy), the button is that one row: its words, done on click, no menu.
const mocks = vi.hoisted(() => ({ place: null as LinkFilePlace | null, clipboard: vi.fn(async () => undefined), toast: vi.fn() }));
vi.mock('../stores/open-file-in-file-editor', () => ({ sessionFilePlace: () => mocks.place }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { clipboardWriteText: mocks.clipboard, openExternal: vi.fn() } } }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: mocks.toast }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: translateSessionMessage }) }));
vi.mock('@renderer/utils/logger', () => ({ log: { error: vi.fn() } }));
vi.mock('@renderer/lib/machine-paths', () => ({ homeDirectory: { name: 'homeDirectory', key: () => null, peekValue: () => '/Users/me' } }));
vi.mock('@/lib/replica', async (original) => ({
  ...await original<typeof import('@/lib/replica')>(),
  // This computer's home; and for a file, the programs the system offers then the file manager (main's `app.fileOpeners`).
  useReplica: (model: { name?: string }) => ({ state: 'value', stale: false, error: null,
    value: model.name === 'fileOpeners' ? [{ id: 'com.apple.TextEdit', label: 'TextEdit' }, { id: 'finder', label: 'Show in Finder' }] : '/Users/me' }),
}));
vi.mock('@renderer/lib/remote-sessions/session-directory', () => ({
  directoryDevices: () => [], liveDeviceSessions: () => ({}), allDirectoryRows: () => [], deviceSessionsOf: () => ({ loading: true, error: null }),
}));
vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>();
  return { ...actual, platform: { ...actual.platform, kind: 'electron' } };
});

const workspace = { local: true, root: '/Users/me/project', workspace: { projectId: 'project-here', workspaceId: 'workspace-here' } };
let menu: ReturnType<typeof useOpenedOutputMenu> | null = null;
let container: HTMLDivElement;
let root: Root;
function Probe() {
  menu = useOpenedOutputMenu({ projectId: 'project-here', sessionId: 'session-here' });
  return menu.menu;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  menu = null;
  vi.clearAllMocks();
});

const copyPath = () => translateSessionMessage('session.copyPath');

it.each([
  ['a task on another computer', { ...workspace, local: false }, { kind: 'file' as const, path: 'notes.md' }, '/Users/me/project/notes.md'],
  ['a file outside home and the working copy', workspace, { kind: 'file' as const, path: '/opt/outside.md' }, '/opt/outside.md'],
])('%s: the button is Copy path itself and copies on click, no menu', async (_case, place, output, copied) => {
  mocks.place = place;
  expect(menu!.commands.outputOpenMode!(output)).toEqual({ label: copyPath(), menu: false });
  await act(async () => menu!.commands.onOutputMenu!({ output, itemId: 'turn-1', anchor: document.body }));
  expect(mocks.clipboard).toHaveBeenCalledWith(copied);
  expect(menu!.menu).toBeNull();
});

it('a file this computer can open keeps the Open with menu, Copy path among its rows', async () => {
  mocks.place = workspace;
  const output = { kind: 'file' as const, path: 'notes.md' };
  expect(menu!.commands.outputOpenMode!(output)).toEqual({ label: translateSessionMessage('transcript.outputMode.choose'), menu: true });
  const anchor = document.createElement('button');
  document.body.append(anchor);
  await act(async () => menu!.commands.onOutputMenu!({ output, itemId: 'turn-1', anchor }));
  expect(mocks.clipboard).not.toHaveBeenCalled();
  expect(document.querySelector('[data-testid="opened-output-menu"]')?.textContent).toContain(copyPath());
  expect(document.querySelector('[data-testid="file-open-with"]')?.textContent).toBe(translateSessionMessage('file.openWith'));
  anchor.remove();
});
