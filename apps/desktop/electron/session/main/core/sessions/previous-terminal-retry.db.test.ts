import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MessageProvider } from '@gugu/session-ui/react/components';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { SessionStartFailedView } from '@renderer/features/sessions/session-start-failed-view';
import { SessionHydrationReconciler } from '@renderer/features/sessions/stores/session-hydration-reconciler';
import { noopLogger } from '@gugu/session-shared/logger';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import { expect, it, vi } from 'vitest';
import { makeTmuxSessionName } from '@main/core/pty/tmux-session-name';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { createSessionpagePlatformHooks } from '../../../../sessionpage/sessionpage-platform-hooks';
import * as platform from '../../../../sessionpage/sessionpage-platform-model';
import { hydrateSession } from './hydrateSession';
import { SessionLife } from './session-life';
import { lifeStore } from './session-pending';
import { stopSessionByPerson } from './session-transport-stop';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, life: undefined as SessionLife | undefined, exec: vi.fn(), settled: vi.fn() }));
vi.mock('lottie-web/build/player/lottie_light', () => ({ default: {} }));
vi.mock('electron', () => ({}));
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: () => ({ sessions: { lifeStop: stopSessionByPerson } }) }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/lib/machine-clients', () => ({}));
vi.mock('@renderer/lib/stores/use-agents', () => ({}));
vi.mock('@renderer/features/settings/agents-page/AgentDetailModal', () => ({}));
vi.mock('@renderer/features/sessions/session-config/use-composer-model-options', () => ({}));
vi.mock('@renderer/features/sessions/session-config/platform-model-catalog', () => ({}));
vi.mock('@main/db/client', () => ({ get db() { return mocks.db; } }));
vi.mock('./session-life', async load => ({ ...await load<typeof import('./session-life')>(), sessionLife: () => mocks.life }));
vi.mock('@main/core/execution-context/local-execution-context', () => ({
  LocalExecutionContext: class { supportsLocalSpawn = false; exec = mocks.exec; },
}));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { settleSessionExited: mocks.settled } }));
vi.mock('@main/core/projects/utils', () => ({ resolveSession: vi.fn() }));
vi.mock('../../../../sessionpage/sessionpage-platform-model', async (load) => ({
  ...await load<typeof platform>(), heldPlatformModelForSession: () => null,
  platformModelForSession: vi.fn(), platformRelaySessionsRestored: vi.fn(),
}));

it('keeps a stopped legacy terminal down through passive hydration until one explicit retry', async ({ onTestFinished }) => {
  const fixture = await openFixture('empty');
  mocks.db = fixture.db;
  onTestFinished(() => { fixture.close(); mocks.db = undefined; mocks.life = undefined; });
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime,provider) VALUES ('s','p','S','pty','qwen')");
  let pane = makeTmuxSessionName(makePtySessionId('p', 's', 's'));
  mocks.exec.mockImplementation(async (_command, args) => {
    if (args[0] === 'kill-session') pane = '';
    return { stdout: pane, stderr: '' };
  });
  const ledger = new Map<string, string>();
  vi.mocked(platform.platformModelForSession).mockImplementation(async ({ sessionId }) => {
    ledger.set(sessionId, 'issued');
    return { accessSessionId: 'issued', expiresAt: null, env: {}, model: 'test-model', spawnEnv: {}, clientArgs: [],
      adapterArgs: [], settingsDocumentPath: null, platformProvider: null, contextWindow: null,
      reasoningEfforts: null, modelCapability: null, switchableModels: [] };
  });
  const hooks = createSessionpagePlatformHooks({ env: {}, authProvider: () => null, provisionDeps: {
    getAuth: async () => null, resolveDeviceId: async () => null,
    provisionOneTrip: async () => { throw new Error('Unexpected provisioning'); },
  } });
  const spawn = vi.fn();
  const replies: string[] = [];
  const owner = mocks.life = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'pty', timing: 'next-tool-call',
      async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
        if (at === 'process') {
          await hooks.ptyPlatform({ sessionId: 's', providerId: 'qwen', projectId: 'p', cwd: '/repo',
            platformModel: { modelId: 'test-model' }, baseCommand: 'qwen', baseArgs: [], workspaceId: 'w',
            start: pane ? 'reattach' : 'fresh' });
          spawn();
        }
        return (at === 'identity' ? { kind: 'private' } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as StageOut[K];
      },
      dispatch: async (_have, row) => {
        replies.push('reply: ' + row.message.text);
        return { result: 'accepted', nativeReceiptId: 'native' };
      }, teardown: vi.fn(), onExit: () => () => {}, onAgent: () => () => {} }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: vi.fn(), letGo: vi.fn(), reportFailure: vi.fn(), publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), now: Date.now });
  await owner.signIn('A');
  const counts = () => [spawn.mock.calls.length, vi.mocked(platform.platformModelForSession).mock.calls.length, ledger.size];
  const dom = new JSDOM('<!doctype html><body></body>');
  for (const key of ['window', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Element', 'getComputedStyle'] as const) vi.stubGlobal(key, dom.window[key]);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const view = document.createElement('div');
  const root = createRoot(view);
  const page = new SessionHydrationReconciler({
    sessionId: 's', log: noopLogger,
    getSessions: () => ({
      hydrateSession: (id, origin) => hydrateSession('p', id, origin),
      dehydrateSession: async () => {},
    }),
    onHydrateError: (sessionId, error) => root.render(createElement(MessageProvider, {
      locale: 'en-US', translate: translateSessionMessage,
      children: createElement(SessionStartFailedView, {
        failure: { sessionId, message: (error as Error).message, retrying: false, runtimeUpgrade: null },
        onRetry: () => page.retry(sessionId),
      }),
    })),
    onHydrated: () => root.render(null),
  });
  onTestFinished(() => { act(() => root.unmount()); page.dispose(); vi.useRealTimers(); dom.window.close(); vi.unstubAllGlobals(); });
  const button = (name: string) => view.querySelector<HTMLButtonElement>('[data-testid="session-start-' + name + '"]');
  await act(async () => page.sync(['s']));
  expect(owner.read('s').awaitsPerson).toBe(true);
  expect(view.textContent).toContain('previous terminal');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // A passive reattachment (e.g. registry disappears and comes back) races the settled status.
  // No interaction with the view between Stop and Retry.
  mocks.settled.mockImplementationOnce(() => {
    setTimeout(() => { page.sync([]); page.sync(['s']); }, 0);
  });
  await act(async () => button('stop')!.click());
  await owner.quiescent('s');
  expect(pane).toBe('');
  expect(counts()).toEqual([0, 0, 0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  await owner.quiescent('s');
  expect(counts()).toEqual([0, 0, 0]);
  expect(page.getFailure('s')).toMatchObject({ message: 'gugu-models:previous-terminal' });
  expect(button('stop')).toBeNull();
  expect(view.textContent).toContain('has stopped');
  expect(view.textContent).not.toContain('previous terminal');
  await act(async () => button('retry')!.click());
  await owner.quiescent('s');
  expect(counts()).toEqual([1, 1, 1]);
  expect(view.textContent).toBe('');
  owner.enqueue({ sessionId: 's', messageId: 'm', text: 'hello', kind: 'ordinary' });
  await owner.quiescent('s');
  expect(replies).toEqual(['reply: hello']);
  expect(counts()).toEqual([1, 1, 1]);
  await owner.signOut();
});
