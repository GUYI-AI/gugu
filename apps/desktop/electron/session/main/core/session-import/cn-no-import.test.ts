import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ preview: vi.fn(), bind: vi.fn(), codex: vi.fn(), outside: vi.fn() }));
vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }));
vi.mock('./bind-local-session', () => ({ bindLocalSession: mocks.bind }));
vi.mock('./claude-history', () => ({ managedClaudeRecord: vi.fn() }));
vi.mock('./codex-tasks', () => ({ importCodexSession: mocks.codex }));
vi.mock('../environment-import/outside-import', () => ({ importOutside: mocks.outside, scanOutsideImport: vi.fn() }));
vi.mock('../environment-import/metadata', () => ({ importItemMetadata: (item: unknown) => item }));
vi.mock('@main/app/app-shutdown', () => ({ appShutdownSignal: new AbortController().signal }));
import { importEnvironmentCategory } from '../environment-import/controller-service';
import { hasLocalSessionSource, offersLocalSessions, setEmdashLocalSessionSource } from './host-source';
import { importLocalSession } from './import-local-session';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({ providerSessionId: 'one', cwd: '/project' });
  setEmdashLocalSessionSource({ list: vi.fn(), preview: mocks.preview, read: vi.fn() });
});

it('offers no session of another app, though this computer can read them', () => {
  expect(hasLocalSessionSource()).toBe(true);
  expect(offersLocalSessions()).toBe(false);
});

it('refuses to import a session before reading it', async () => {
  await expect(importLocalSession({ engine: 'claude-code', filePath: '/record.jsonl', providerSessionId: 'one', title: 'One', cwd: '/project' })).rejects.toThrow('does not import');
  expect(mocks.preview).not.toHaveBeenCalled();
  expect(mocks.bind).not.toHaveBeenCalled();
});

it('refuses to import from an outside app', async () => {
  mocks.outside.mockResolvedValue({ items: [] });
  await expect(importEnvironmentCategory({ source: 'workbuddy', category: 'skills', requestId: 'one', selection: [] }))
    .rejects.toThrow('does not import');
  expect(mocks.outside).not.toHaveBeenCalled();
});
