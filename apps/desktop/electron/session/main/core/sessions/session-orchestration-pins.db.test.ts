/**
 * Pins for session-orchestration paths that session-orchestration.db.test.ts does not reach: a session_message's
 * `source_link` (the request line on the envelope, the link remembered on the target), `resolveCreateModelChoice`
 * (the new-session box's pick → the session's model record), and the three pane exports a tool call never goes through
 * (`openSessionFileForApp`, `openTaskBrowserPane`, `showTaskPageOnDesktop`). They pin today's answers so a split of that
 * file that moves these functions has to keep them. The module mocks are that suite's, with the same factories.
 */
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { setSessionIdentityHost } from './session-identity-host';
import { setSessionNamer } from './session-name';

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  emit: vi.fn(),
  on: vi.fn(),
  /** The pane's answer to the last request (requestPaneOpen listens on the result channel). */
  listener: undefined as ((result: { requestId: string } & Record<string, unknown>) => void) | undefined,
  nextResult: { success: true } as Record<string, unknown>,
  sendMessage: vi.fn(),
  listLocalModels: vi.fn(),
  listLocalPlatformModels: vi.fn(),
  workspaces: new Map<string, { path: string; fileSystem: { stat: unknown } }>(),
}));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@main/core/acp/controller', () => ({
  peekAcpRuntimeClient: async () => null,
  getAcpRuntimeClient: async () => ({ startSession: vi.fn(), stopSession: vi.fn() }),
}));
vi.mock('@main/core/acp/session-summary-reader', () => ({ readAcpSessionSummaries: async () => ({}) }));
vi.mock('@main/core/agent-hooks/agent-hook-service', () => ({ agentHookService: { emitAgentEvent: vi.fn() } }));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({
  agentStatusWriter: { birth: vi.fn(async () => undefined), settleSessionExited: vi.fn(async () => undefined) },
}));
vi.mock('@main/core/projects/utils', () => ({
  resolveWorkspace: (_projectId: string, workspaceId: string) => mocks.workspaces.get(workspaceId),
  resolveSession: () => null,
}));
vi.mock('@main/core/projects/project-manager', () => ({ projectManager: { getProject: () => null } }));
vi.mock('@main/core/mcp-library/service', () => ({ mcpLibraryService: { list: async () => [] } }));
vi.mock('@main/core/projects/settings/resolve-tmux-enabled', () => ({ resolveTmuxEnabled: () => true }));
vi.mock('@main/core/sessions/session-service', () => ({ sessionService: { ensureSessionMounted: vi.fn() } }));
vi.mock('@main/core/pty/tmux-session-name', () => ({
  killTmuxSession: vi.fn(async () => undefined),
  listTmuxSessionNames: vi.fn(async () => []),
  makeTmuxSessionName: (ptySessionId: string) => `tmux:${ptySessionId}`,
  decodeTmuxSessionName: (name: string) => (name.startsWith('tmux:') ? name.slice('tmux:'.length) : null),
}));
vi.mock('@main/lib/events', () => ({ events: { emit: mocks.emit, on: mocks.on } }));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({
  interrupt: vi.fn(async () => undefined), restore: vi.fn(), enqueue: vi.fn(), start: vi.fn(),
  recoverQueuedDelivery: vi.fn(() => ({ state: 'waiting' })),
  status: () => ({ kind: 'dormant', stage: null }),
}) }));
vi.mock('./sendMessage', () => ({
  sendMessage: mocks.sendMessage,
  readAcceptedMessage: vi.fn(),
  SessionDirectDeliveryError: class SessionDirectDeliveryError extends Error {
    readonly code = 'SESSION_DIRECT_NOT_LIVE';
  },
}));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  localAgentForSession: vi.fn(async () => null),
}));
vi.mock('../session-timeline/create-session', () => ({ resolveProjectWorkspace: vi.fn(), resolveCreateEffort: vi.fn(), createModels: vi.fn() }));
vi.mock('@main/core/session-timeline/preview-rpc', () => ({
  readSessionPreview: async () => ({ ok: true, value: { running: false, now: null, ended: null, entries: [] } }),
}));
vi.mock('../apps/apps-root', () => ({
  appsService: () => ({ list: () => ({ extensions: [], invalid: [] }) }),
}));
vi.mock('../agents/session-platform-model-catalog', async (original) => ({
  ...await original<typeof import('../agents/session-platform-model-catalog')>(),
  listLocalPlatformModels: (...args: unknown[]) => mocks.listLocalPlatformModels(...args),
}));
vi.mock('../agents/session-discovery', async () => {
  const actual = await vi.importActual<typeof import('../agents/session-discovery')>('../agents/session-discovery');
  return {
    ...actual,
    listLocalModels: (...args: unknown[]) => mocks.listLocalModels(...args),
    };
});

import {
  sessionCancelBrowserAcquireChannel,
  sessionOpenBrowserInPaneChannel,
  sessionOpenFileInPaneChannel,
} from '@shared/events/appEvents';
import { sessionOutputs } from './session-outputs';
import { resolveCreateModelChoice } from './spawn-model-selection';
import {
  openSessionFileForApp,
  openSessionBrowserPane,
  runSessionAction,
  setRemotePaneOpener,
  setTabAppManifestReader,
  showSessionAppPageOnDesktop,
  type SessionCallerContext,
} from './session-orchestration';

const CHAT = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';
const LINK = `gugu-chat://${CHAT}/${MESSAGE}`;
const context: SessionCallerContext = { sessionId: 'caller', projectId: 'project-1', workspaceId: 'workspace-1' };
const target = { projectId: 'project-1', sessionId: 'target' };

let fixture: Awaited<ReturnType<typeof openFixture>>;

beforeEach(async () => {
  setTabAppManifestReader(() => undefined);
  setSessionNamer({ defaultName: async (provider, taken) => `${provider} ${taken.length + 1}`, renameBound: async () => { throw new Error('no identities in this test'); } });
  fixture = await openFixture('empty');
  setSessionIdentityHost({ detachmentTarget: async () => null, archive: async () => null, release: async () => {}, restore: async () => {} });
  mocks.db = fixture.db;
  mocks.listener = undefined;
  mocks.nextResult = { success: true };
  mocks.on.mockReset();
  mocks.on.mockImplementation((_channel: unknown, listener: typeof mocks.listener) => {
    mocks.listener = listener;
    return () => {
      if (mocks.listener === listener) mocks.listener = undefined;
    };
  });
  mocks.emit.mockReset();
  mocks.emit.mockImplementation((_channel: unknown, request: unknown) => {
    if (!request || typeof request !== 'object' || !('requestId' in request)) return;
    queueMicrotask(() => mocks.listener?.({ requestId: String(request.requestId), ...mocks.nextResult }));
  });
  mocks.sendMessage.mockReset();
  mocks.sendMessage.mockImplementation(async (input: { clientMessageId: string }) => ({ id: input.clientMessageId, status: 'delivered' }));
  mocks.listLocalModels.mockReset();
  mocks.listLocalModels.mockResolvedValue({ models: [] });
  mocks.listLocalPlatformModels.mockReset();
  mocks.listLocalPlatformModels.mockResolvedValue({ models: [], meta: { available: false, reason: null } });
  mocks.workspaces.clear();
  mocks.workspaces.set('workspace-1', { path: '/repo/ws-1', fileSystem: { stat: vi.fn() } });
  fixture.sqlite.exec(`
    INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project 1', '/repo');
    INSERT INTO workspaces (id, type, path) VALUES ('workspace-1', 'local', '/repo/ws-1');
    INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
      VALUES ('caller', 'project-1', 'workspace-1', 'codex', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Caller'));
    INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
      VALUES ('target', 'project-1', 'workspace-1', 'codex', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Target'));
  `);
});

afterEach(() => {
  setRemotePaneOpener(null);
  setSessionIdentityHost(null);
  setSessionNamer(null);
  fixture.close();
  mocks.db = undefined;
});

describe('a session_message with source_link (withActivitySource / rememberActivitySource)', () => {
  const sourceLinks = async () => ((await runSessionAction(context, { action: 'get', session_id: 'target' })) as { source_links?: string[] }).source_links;

  it('puts the request line above the text, and remembers the link on the target once', async () => {
    const sent = (await runSessionAction(context, { action: 'message', session_ids: ['target'], text: '  hello  ', source_link: LINK })) as
      { recipients: Array<{ to: string; status: string }> };
    expect(sent.recipients).toEqual([expect.objectContaining({ to: 'session:target', status: 'delivered' })]);
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
    expect(mocks.sendMessage.mock.calls[0]![0]).toMatchObject({ projectId: 'project-1', sessionId: 'target', kind: 'session-direct' });
    expect(mocks.sendMessage.mock.calls[0]![0].text).toContain(`Source: [original request](${LINK})\n\nhello`);
    expect(await sourceLinks()).toEqual([LINK]);

    await runSessionAction(context, { action: 'message', session_ids: ['target'], text: 'again', source_link: LINK });
    expect(await sourceLinks()).toEqual([LINK]);
  });

  it('refuses a link with no message in it before anything is sent or remembered', async () => {
    await expect(runSessionAction(context, { action: 'message', session_ids: ['target'], text: 'hello', source_link: `gugu-chat://${CHAT}` }))
      .rejects.toThrow('source_link requires a message reference');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(await sourceLinks()).toBeUndefined();
  });
});

describe('resolveCreateModelChoice', () => {
  it('checks a queued Codex create against the current catalog, never the account in the old option', async () => {
    mocks.listLocalModels.mockResolvedValue({ models: [{ id: 'luna', source: 'harness' }] });
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:luna' }], meta: { available: true, reason: null } });
    const legacy = 'subscription:old-account:luna';
    await expect(resolveCreateModelChoice('codex', 'acp', legacy)).resolves.toEqual({ model: 'luna', platformModel: null });
    expect(mocks.listLocalModels).toHaveBeenCalledWith('codex', { transport: 'acp' });
    mocks.listLocalModels.mockResolvedValue({ models: [] });
    await expect(resolveCreateModelChoice('codex', 'acp', legacy)).rejects.toThrow('platform:luna');
    await expect(resolveCreateModelChoice('claude', 'acp', legacy)).resolves.toEqual({ model: legacy, platformModel: null });
  });

  it('names nothing for no id', async () => {
    await expect(resolveCreateModelChoice('codex', 'acp', undefined)).resolves.toBeUndefined();
    await expect(resolveCreateModelChoice('codex', 'acp', '   ')).resolves.toBeUndefined();
    expect(mocks.listLocalModels).not.toHaveBeenCalled();
  });

  it('a bare id the engine lists as its own is that model, even when the Gugu catalog has the same name', async () => {
    mocks.listLocalModels.mockResolvedValue({ models: [{ id: 'luna', source: 'harness' }] });
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:luna' }], meta: { available: true, reason: null } });
    await expect(resolveCreateModelChoice('codex', 'acp', ' luna ')).resolves.toEqual({ model: 'luna', platformModel: null });
    expect(mocks.listLocalModels).toHaveBeenCalledWith('codex', { transport: 'acp' });
  });

  it('a platform id in this leg\'s Gugu catalog is a platform model', async () => {
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:luna' }], meta: { available: true, reason: null } });
    await expect(resolveCreateModelChoice('codex', 'pty', 'platform:luna')).resolves.toEqual({ model: null, platformModel: { modelId: 'luna' } });
    expect(mocks.listLocalModels).not.toHaveBeenCalled();
    expect(mocks.listLocalPlatformModels).toHaveBeenCalledWith('codex', 'pty');
  });

  it('refuses a platform id the catalog does not list, with the leg\'s reason when it has one', async () => {
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [], meta: { available: false, reason: 'no Gugu models on this leg' } });
    await expect(resolveCreateModelChoice('codex', 'acp', 'platform:nope'))
      .rejects.toThrow("model 'platform:nope' is not available for codex on acp sessions: no Gugu models on this leg");
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [], meta: { available: true, reason: null } });
    await expect(resolveCreateModelChoice('codex', 'acp', 'platform:nope'))
      .rejects.toThrow("model 'platform:nope' is not in the Gugu model catalog for codex on acp sessions; pick one from session_list_models");
  });

  it('refuses a membership model, and a bare Gugu model name the engine does not list as its own', async () => {
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:pro', requires_membership: true }], meta: { available: true, reason: null } });
    await expect(resolveCreateModelChoice('codex', 'acp', 'platform:pro')).rejects.toThrow("model 'platform:pro' is not available to this account");
    mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:luna' }], meta: { available: true, reason: null } });
    await expect(resolveCreateModelChoice('codex', 'acp', 'luna')).rejects.toThrow("'luna' is a Gugu-provided model; pass it as 'platform:luna'");
  });

  it('any other bare id is kept as the engine\'s own model', async () => {
    await expect(resolveCreateModelChoice('claude', 'acp', 'opus-x')).resolves.toEqual({ model: 'opus-x', platformModel: null });
  });
});

describe('openSessionFileForApp', () => {
  it('asks the pane to open the file pinned, answers what opened it, and records the file as an output', async () => {
    mocks.nextResult = { success: true, openedWith: 'acme.sheet' };
    await expect(openSessionFileForApp({ ...target, path: '/repo/ws-1/a.csv', ask: false })).resolves.toBe('acme.sheet');
    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenFileInPaneChannel, {
      requestId: expect.any(String), projectId: 'project-1', sessionId: 'target', path: '/repo/ws-1/a.csv', external: false, intent: 'pinned',
    });
    expect(await sessionOutputs('target')).toEqual([{ kind: 'file', path: '/repo/ws-1/a.csv' }]);
  });

  it('with ask, says so to the pane; the built-in editor is null', async () => {
    await expect(openSessionFileForApp({ ...target, path: '/repo/ws-1/b.md', ask: true })).resolves.toBeNull();
    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenFileInPaneChannel, expect.objectContaining({ path: '/repo/ws-1/b.md', ask: true }));
  });

  it('passes the pane\'s refusal through and records nothing', async () => {
    mocks.nextResult = { success: false, error: 'the person did not pick an App' };
    await expect(openSessionFileForApp({ ...target, path: '/repo/ws-1/c.md', ask: true })).rejects.toThrow('the person did not pick an App');
    expect(await sessionOutputs('target')).toEqual([]);
  });
});

describe('openTaskBrowserPane', () => {
  it('acquires the task\'s browser tab for a url and records a page it created', async () => {
    mocks.nextResult = { success: true, browserId: 'browser-1', created: true };
    await expect(openSessionBrowserPane(target, 'https://example.com/page')).resolves.toBe('browser-1');
    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenBrowserInPaneChannel, {
      requestId: expect.any(String), projectId: 'project-1', sessionId: 'target', url: 'https://example.com/page', intent: 'pinned',
      acquire: { tabId: undefined, createIfMissing: true, deadline: expect.any(Number) },
    });
    expect(await sessionOutputs('target')).toEqual([{ kind: 'page', url: 'https://example.com/page' }]);
  });

  it('a named tab is restored, never created, and a blank page is never recorded', async () => {
    mocks.nextResult = { success: true, browserId: 'browser-2', created: true };
    await expect(openSessionBrowserPane(target, undefined, undefined, 'tab-2')).resolves.toBe('browser-2');
    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenBrowserInPaneChannel, expect.objectContaining({
      url: 'about:blank', acquire: expect.objectContaining({ tabId: 'tab-2', createIfMissing: false }),
    }));
    expect(await sessionOutputs('target')).toEqual([]);
  });

  it('refuses a url the browser pane cannot load before asking it', async () => {
    await expect(openSessionBrowserPane(target, 'ftp://example.com/x')).rejects.toThrow('cannot open this url (unsupported-protocol): ftp://example.com/x');
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('cancels the acquisition when the pane refuses, and needs the tab the pane restored', async () => {
    mocks.nextResult = { success: false, error: 'no browser here' };
    await expect(openSessionBrowserPane(target, 'https://example.com/page')).rejects.toThrow('no browser here');
    const requestId = mocks.emit.mock.calls[0]![1].requestId;
    expect(mocks.emit).toHaveBeenCalledWith(sessionCancelBrowserAcquireChannel, { requestId });

    mocks.nextResult = { success: true };
    await expect(openSessionBrowserPane(target, 'https://example.com/page')).rejects.toThrow('the session pane did not identify the browser tab it restored');
  });

  it('on a computer with no window it says so and asks nothing', async () => {
    setRemotePaneOpener({ open: vi.fn() } as never);
    await expect(openSessionBrowserPane(target, 'https://example.com/page'))
      .rejects.toThrow('this computer has no window: the browser tools only work for sessions on a desktop');
    expect(mocks.emit).not.toHaveBeenCalled();
  });
});

describe('showTaskPageOnDesktop', () => {
  it('does nothing on a computer with windows', async () => {
    await expect(showSessionAppPageOnDesktop('target')).resolves.toBeUndefined();
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('on a Gugu server hands the task page to the desktop watching the task', async () => {
    const open = vi.fn(async () => ({ tabs: [] }));
    setRemotePaneOpener({ open } as never);
    await expect(showSessionAppPageOnDesktop('target')).resolves.toBeUndefined();
    expect(open).toHaveBeenCalledExactlyOnceWith('target', { kind: 'task-page' }, 'pinned', undefined);
  });
});
