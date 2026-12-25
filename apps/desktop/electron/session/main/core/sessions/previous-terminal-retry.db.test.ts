import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { piAgentDir } from '@gugu/session-plugins/agents/pi-agent-dir';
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
import { sessions } from '@main/db/schema';
import { makeTmuxSessionName } from '@main/core/pty/tmux-session-name';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { createSessionpagePlatformHooks } from '../../../../sessionpage/sessionpage-platform-hooks';
import * as platform from '../../../../sessionpage/sessionpage-platform-model';
import { hydrateSession } from './hydrateSession';
import { resolveAgentSessionCommandArgs } from './resolve-agent-session-command';
import { mapSessionRowToLifecycle } from './utils';
import { SessionLife } from './session-life';
import { lifeStore } from './session-pending';
import { forgetSessionProcess, recordSessionProcess } from './session-process';
import { stopSessionByPerson } from './session-transport-stop';

const mocks = vi.hoisted(() => ({ stopping: undefined as Promise<void> | undefined, db: undefined as AppDb | undefined, life: undefined as SessionLife | undefined, exec: vi.fn(), settled: vi.fn() }));
vi.mock('lottie-web/build/player/lottie_light', () => ({ default: {} }));
vi.mock('electron', () => ({}));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: () => ({ sessions: { lifeStop: (...args: Parameters<typeof stopSessionByPerson>) => mocks.stopping = stopSessionByPerson(...args) } }) }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/lib/machine-clients', () => ({}));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({}));
vi.mock('@renderer/lib/open-shell-settings', () => ({}));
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

const record = (id: string, bird: string) => [
  { type: 'session', version: 3, id, cwd: '/repo' },
  { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: bird } },
].map(row => JSON.stringify(row)).join('\n') + '\n';

function piSource(scenario: string, boundary: string | undefined) {
  let source = scenario === 'pi-damaged' ? record('wrong', 'owl') : record('first', 'parrot');
  if (boundary) {
    // Count the closing brace of the first user object, not the following LF.
    const block = 64 * 1024;
    const pad = boundary === 'utf8' ? block - 1 - source.indexOf('parrot')
      : Number(boundary) - Buffer.byteLength(record('first', '').trimEnd());
    source = record('first', 'a'.repeat(pad) + (boundary === 'utf8' ? '鸽' : ''));
    if (boundary === 'utf8') expect(Buffer.from(source).indexOf('鸽')).toBe(block - 1);
    else expect(Buffer.byteLength(source.trimEnd())).toBe(Number(boundary));
  }
  if (scenario === 'pi-no-user') source = source.replace('"user"', '"assistant"');
  if (scenario === 'pi-incomplete') source = source.slice(0, -2);
  if (scenario === 'pi-valid-before-truncation') source += '{"type":';
  return source;
}

it.for([
  'qwen', 'pi-placeholder', 'pi-missing', 'pi-damaged', 'pi-record', 'pi-bound', 'pi-old-view',
  'pi-no-user', 'pi-incomplete', 'pi-valid-before-truncation',
  ...['pi-bound', 'pi-old-view'].flatMap(path => ['65536', '65537', 'utf8'].map(size => path + '/' + size)),
])(
  'keeps a stopped legacy %s terminal down through passive hydration until one explicit retry', async (input, { onTestFinished }) => {
  const [scenario, boundary] = input.split('/');
  const fixture = await openFixture('empty');
  mocks.db = fixture.db;
  onTestFinished(() => { fixture.close(); mocks.db = undefined; mocks.life = undefined; });
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES ('p','P','/repo'); INSERT INTO sessions(id,project_id,title,runtime,provider) VALUES ('s','p','S','pty','qwen')");
  vi.clearAllMocks();
  mocks.settled.mockReset();
  const home = await mkdtemp(join(tmpdir(), 'previous-pi-'));
  vi.stubEnv('GUGU_HOME', home);
  onTestFinished(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });
  const providerId = scenario === 'qwen' ? 'qwen' : 'pi';
  const dir = join(piAgentDir('tui', home), 'sessions', '--repo--');
  await mkdir(dir, { recursive: true });
  const first = join(dir, 'one_first.jsonl');
  const later = join(dir, 'two_second.jsonl');
  const source = piSource(scenario, boundary);
  if (scenario !== 'pi-missing') await writeFile(first, source);
  await writeFile(later, record('second', 'UNKNOWN'));
  const recorded = scenario === 'pi-old-view' ? join(home, 'runtime-sessions', 'pi-agent', 'removed', 'sessions', '--repo--', 'one_first.jsonl')
    : scenario === 'pi-placeholder' || scenario === 'pi-record' ? 's' : first;
  if (providerId === 'pi') fixture.sqlite.prepare("UPDATE sessions SET provider='pi', provider_session_id=?, config=? WHERE id='s'").run(
    recorded, JSON.stringify({ version: '1', type: 'pty', agentDisplayName: 'Pi', ...(scenario === 'pi-record' && { nativeRecord: { providerSessionId: 'first', path: first } }) }));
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
          await hooks.ptyPlatform({ sessionId: 's', providerId, projectId: 'p', cwd: '/repo',
            platformModel: { modelId: 'test-model' }, baseCommand: providerId, baseArgs: [], workspaceId: 'w',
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
    markRead: vi.fn(), letGo: vi.fn(), reportFailure: vi.fn(), publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
  await owner.signIn('A');
  const counts = () => [spawn.mock.calls.length, vi.mocked(platform.platformModelForSession).mock.calls.length, ledger.size];
  const dom = new JSDOM('<!doctype html><body></body>');
  for (const key of ['window', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Element', 'getComputedStyle'] as const) vi.stubGlobal(key, dom.window[key]);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const view = document.createElement('div');
  const root = createRoot(view);
  let mounts = 0;
  const page = new SessionHydrationReconciler({
    sessionId: 's', log: noopLogger,
    getSessions: () => ({
      hydrateSession: (id, origin) => hydrateSession('p', id, origin),
      dehydrateSession: async () => {},
    }),
    onHydrateError: (sessionId, error) => root.render(createElement(MessageProvider, {
      key: ++mounts, locale: 'en-US', translate: translateSessionMessage,
      children: createElement(SessionStartFailedView, {
        failure: { sessionId, message: (error as Error).message, retrying: false, runtimeUpgrade: null },
        onRetry: () => page.retry(sessionId),
      }),
    })),
    onHydrated: () => root.render(null),
  });
  onTestFinished(() => { act(() => root.unmount()); page.dispose(); vi.useRealTimers(); dom.window.close(); vi.unstubAllGlobals(); });
  const button = (name: string) => view.querySelector<HTMLButtonElement>('[data-testid="session-start-' + name + '"]');
  // React does not await event handlers. Settle the actual IPC promise (including the filesystem check).
  const clickStop = (name: string) => act(async () => {
    button(name)!.click();
    await Promise.allSettled([mocks.stopping]);
  });
  await act(async () => page.sync(['s']));
  expect(owner.read('s').awaitsPerson).toBe(true);
  expect(view.textContent).toContain('previous terminal');
  expect(view.textContent).toContain('may have been interrupted');
  if (scenario === 'qwen') {
    await expect(hydrateSession('p', 's')).rejects.toThrow('gugu-models:previous-terminal');
    recordSessionProcess('s', { home: 'tmux', start: 'reattach' });
    try {
      await expect(hydrateSession('p', 's')).rejects.toThrow('gugu-models:previous-terminal');
    } finally {
      forgetSessionProcess('s');
    }
    mocks.exec.mockRejectedValueOnce(new Error('fixture cannot read tmux'));
    await expect(hydrateSession('p', 's')).rejects.toThrow('fixture cannot read tmux');
    expect(counts()).toEqual([0, 0, 0]);
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // A passive reattachment (e.g. registry disappears and comes back) races the settled status.
  // No interaction with the view between Stop and Retry.
  mocks.settled.mockImplementationOnce(() => {
    setTimeout(() => { page.sync([]); page.sync(['s']); }, 0);
  });
  await clickStop('stop');
  await owner.quiescent('s');
  const needsConsent = ['pi-placeholder', 'pi-missing', 'pi-damaged', 'pi-no-user', 'pi-incomplete'].includes(scenario);
  if (!needsConsent) expect(view.textContent).not.toContain('lose the previous context');
  if (needsConsent) {
    expect(pane).not.toBe('');
    expect(view.textContent).toContain('lose the previous context');
    expect(button('retry')).toBeNull();
    await act(async () => button('keep')!.click());
    expect(pane).not.toBe('');
    expect(mocks.settled).not.toHaveBeenCalled();
    expect(counts()).toEqual([0, 0, 0]);
    await clickStop('stop');
    await clickStop('confirm');
    await owner.quiescent('s');
  }
  expect(pane).toBe('');
  if (providerId === 'pi') {
    expect(fixture.sqlite.prepare("SELECT provider_session_id FROM sessions WHERE id='s'").get())
      .toEqual({ provider_session_id: needsConsent ? 's' : first });
    const session = mapSessionRowToLifecycle(fixture.db.select().from(sessions).get()!);
    expect(resolveAgentSessionCommandArgs(session, true)).toEqual({ cliSessionId: needsConsent ? 's' : first, isResuming: !needsConsent });
    if (scenario !== 'pi-missing') expect(await readFile(first, 'utf8')).toBe(source);
    expect(await readFile(later, 'utf8')).toBe(record('second', 'UNKNOWN'));
  }
  expect(counts()).toEqual([0, 0, 0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  await owner.quiescent('s');
  expect(counts()).toEqual([0, 0, 0]);
  expect(mounts).toBe(2);
  expect(page.getFailure('s')).toMatchObject({ message: 'gugu-models:previous-terminal-stopped' });
  expect(owner.read('s').awaitsPerson).toBe(true);
  expect(button('stop')).toBeNull();
  expect(view.textContent).toContain('has stopped');
  expect(view.textContent).not.toContain('previous terminal');
  expect(view.textContent).not.toContain('interrupted');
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
