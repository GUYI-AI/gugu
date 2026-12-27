import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExitFact, Gen, ProcessLease, StageOut } from '@gugu/core/local/session-life/types';

type Summary = { lifecycle: string; failure?: { kind: string; message: string; exitCode?: number | null; signal?: string | null } | null };
const h = vi.hoisted(() => ({
  catalog: { kind: 'unknown' } as unknown,
  current: 'work',
  lookup: vi.fn(),
  watchers: new Map<string, (summary: Summary | undefined) => void>(),
  gone: null as ((cause: string) => void) | null,
  client: { tag: 'worker-client' },
  get lease() {
    return { client: this.client, running: () => true,
      onGone: (cb: (cause: string) => void) => { this.gone = cb; return () => { this.gone = null; }; } };
  },
  stopAndSettle: vi.fn(async (_client: unknown, _id: string) => undefined),
  inject: vi.fn(),
  logError: vi.fn(),
  reportTurnFailure: vi.fn(async (_row: unknown, _cause: unknown) => {}),
  release: vi.fn(async (_id: string, _generation?: string) => undefined),
  preparePlatform: vi.fn(async (_info: unknown): Promise<string | null> => null),
  platformModel: null as { modelId: string } | null,
  identity: null as unknown,
  parentAgent: null as { gugu_user_id?: string } | null,
  /** The in-memory registry: empty until something mounts the session (e.g. right after a restart). */
  registered: true,
  identityCwd: null as string | null,
  startSession: vi.fn(),
  provider: 'claude',
  piPrepared: vi.fn(),
  piWrites: vi.fn(async (_id: string) => {}),
  /** The session's queue as the channel stage reads it when it is admitted. */
  pending: { queued: [] as number[], dispatching: [] as number[] },
  platformInjection: vi.fn(async (command: unknown): Promise<{ command: unknown; injected: boolean; files?: string[]; autoReview?: unknown }> => ({ command, injected: false })),
  resolvedCli: vi.fn(async (command: { input: object }, _review?: unknown) => ({ ...command, input: { ...command.input, runContext: {} } })),
}));

vi.mock('./agent-status-bridge', () => ({
  acpAgentStatusBridge: { watch: (id: string, cb: (summary: Summary | undefined) => void) => { h.watchers.set(id, cb); return () => h.watchers.delete(id); } },
}));
vi.mock('./runtime-process/host', () => ({
  callSessionStart: (start: () => Promise<unknown>) => start(),
  persistProviderSessionMissing: vi.fn(),
  persistReturnedProviderSessionId: vi.fn(),
  persistSessionMcpServers: vi.fn(async () => undefined),
  acpWorkerLease: async () => h.lease,
  stopAcpSessionAndSettle: h.stopAndSettle,
  readSessionInjectionFacts: async () => ({ agentDisplayName: undefined, platformModel: h.platformModel }),
  provisionStartIdentity: async (input: { cwd: string }) => { h.identityCwd = input.cwd; return h.identity; },
  withEmdashPlatformInjection: h.platformInjection,
  withHostResolvedCli: h.resolvedCli,
  withEmdashMcpInjection: async (command: { input: { sessionId: string } }, _lifecycle: unknown, _facts: unknown, _identity: unknown, _text: unknown, apply?: (write: () => Promise<void>) => Promise<void>) => {
    if (apply) {
      h.piPrepared(command.input.sessionId);
      await apply(() => h.piWrites(command.input.sessionId));
    }
    return { command };
  },
}));
vi.mock('./inject-prompt', () => ({ injectEmdashPromptDetached: h.inject }));
vi.mock('../agents/harness-model-catalog', () => ({
  lookupHarnessModelCatalog: async (id: string, options: unknown) => id === 'codex' ? h.lookup(options) : { state: h.catalog, refreshing: false },
}));
vi.mock('../agents/harness-connections', () => ({
  listSignedInCodexAccounts: async () => ['personal', 'work'].map(id => ({ id, current: id === h.current })),
}));
vi.mock('../agent-config/runtime-process/host', () => ({ readPublishedAgentConfig: async () => null }));
vi.mock('../dependencies/dependency-managers', () => ({ getDependencyManager: async () => ({ get: () => ({ version: '1.2.3' }) }) }));
vi.mock('@main/lib/logger', () => ({ log: { error: h.logError } }));
vi.mock('../sessions/session-life-host', () => ({ sessionLifeSources: { reportTurnFailure: h.reportTurnFailure } }));
vi.mock('./emdash-platform-injector', async original => ({
  ...await original<typeof import('./emdash-platform-injector')>(), prepareEmdashPlatformSession: h.preparePlatform,
}));
vi.mock('@main/core/sessions/runtime-fork-ownership', () => ({ recordRuntimeForkOwnership: vi.fn() }));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({ localAgentForSession: async () => h.parentAgent }));
vi.mock('@main/core/projects/utils', () => ({ resolveWorkspace: () => (h.registered ? { path: '/repo' } : null), persistedWorkspacePath: () => '/repo' }));
vi.mock('@main/core/sessions/getSessions', () => ({ getSessions: async () => ['s', 'first', 'queued', 'next'].map(id => ({ id, runtime: 'acp', providerId: h.provider, projectId: 'p', workspaceId: 'w', providerSessionId: null })) }));
vi.mock('@main/core/acp/acp-start-input', () => ({ acpStartInputFor: (row: { id: string; providerId: string; projectId: string }, _workspace: string, cwd: string) => ({ sessionId: row.id, providerId: row.providerId, projectId: row.projectId, cwd }) }));
vi.mock('@main/core/sessions/session-service', () => ({ sessionService: {} }));
vi.mock('./runtime-process/resume-history', () => ({ resumeHistoryFacts: vi.fn() }));
vi.mock('./sandbox-plan', () => ({ sessionSandboxed: async () => false }));
vi.mock('../sessions/session-pending', () => ({ lifeStore: { pending: () => h.pending, unaccepted: () => [] } }));
vi.mock('./runtime-process/session-persistence-policy', () => ({ persistAcpStartResult: vi.fn() }));

import { acpWorkerLease } from './runtime-process/host';
import { pendingView } from '../sessions/session-life-adapter';
import { createAcpLegAdapter, PI_STARTUP_TIMEOUT_MS } from './session-life-acp';
import { connectionLaunches } from '../agents/connection-launches';
import { setEmdashPlatformRelease } from './emdash-platform-injector';
import { sessionLaunchSandboxed } from '../../../../foundation/session-sandbox';

const gen = { auth: 1, attempt: 1 } as unknown as Gen;
const ctx = (steer = false) => ({ gen, signal: new AbortController().signal, steer });
const row = { seq: 1, sessionId: 's', kind: 'ordinary', state: 'dispatching', message: { id: 'm', text: 'hi' }, sources: [], turn: { kind: 'prompt' } } as never;
const processLease = async () => (await acpWorkerLease('s')) as unknown as ProcessLease;
const goalCatalog = { kind: 'ready', models: [], selected: null, efforts: [], selectedEffort: null, commands: [{ name: 'goal', description: 'Set a goal' }] };
const agentCardTurn = (text: string) => ({ ...(row as object), message: { id: 'm', text }, turn: { kind: 'chat-page-first-turn' } }) as never;
function agentCardCapabilities() {
  const envelope = { kind: 'envelope', envelope: { guguUserId: '11111111-1111-4111-8111-111111111111', chatId: '22222222-2222-4222-8222-222222222222', messageId: '33333333-3333-4333-8333-333333333333', senderUserId: '44444444-4444-4444-8444-444444444444', replyTo: null, threadRootId: null },
    identities: new Map(), chat: { publicId: 1, name: 'group', kind: 'group' }, timestamp: '2026-11-27 09:00 UTC+0' };
  return { capabilities: { injection: { firstTurn: envelope } } } as never;
}
/** An attempt past its identity stage: dispatch reads the session's harness from it. */
async function boundAdapter() {
  h.identity = { guguAgentUserId: 'agent-1', chatId: 'dm' };
  const adapter = createAcpLegAdapter('s', null);
  await adapter.run('identity', {}, ctx());
  return adapter;
}

beforeEach(() => {
  h.watchers.clear(); h.gone = null; h.identity = null; h.parentAgent = null; h.platformModel = null; h.provider = 'claude'; vi.clearAllMocks();
  const proofs = new Map<string, Promise<void>>();
  const actualRelease = (id: string, generation?: string) => {
    const pending = generation === undefined ? h.release(id) : h.release(id, generation); proofs.set(JSON.stringify([id, generation]), pending); return pending;
  };
  setEmdashPlatformRelease((id, generation) => {
    if (id === null) throw new Error('Unexpected fixture bulk release');
    return actualRelease(id, generation);
  }, async (id, generation) => {
    await (proofs.get(JSON.stringify([id, generation])) ?? actualRelease(id, generation));
    return { status: 'settled', sessionId: id, generation };
  });
});

async function piAttempt(id: string) {
  h.provider = 'pi';
  h.identity = { guguAgentUserId: 'pi-agent', chatId: 'dm' };
  const controller = new AbortController();
  const context = { gen, signal: controller.signal };
  const adapter = createAcpLegAdapter(id, null);
  await adapter.run('identity', {}, context);
  const capabilities = () => adapter.run('capabilities', { workspace: { workspaceId: 'w', path: '/repo' } } as never, context);
  return { adapter, controller, context, capabilities };
}

function piChannel(attempt: Awaited<ReturnType<typeof piAttempt>>) {
  return attempt.adapter.run('channel', {
    process: { client: { startSession: h.startSession } },
    cli: { command: { input: { providerId: 'pi', projectId: 'p', cwd: '/repo' } } },
    capabilities: { injection: {}, facts: {} },
    platform: { injected: false },
  } as never, attempt.context);
}

describe('Pi ACP shared startup settings', () => {
  it.each([true, false])('lets the next writer proceed after a start result with success=%s', async (success) => {
    const first = await piAttempt('first');
    const next = await piAttempt('next');
    await first.capabilities();
    const subsequent = next.capabilities();
    await vi.waitFor(() => expect(h.piPrepared).toHaveBeenCalledWith('next'));
    const handshake = Promise.withResolvers<unknown>();
    h.startSession.mockReturnValueOnce(handshake.promise);
    const admission = piChannel(first);
    expect(h.piWrites.mock.calls).toEqual([['first']]);
    if (success) {
      handshake.resolve({ success: true, data: { providerSessionId: 'native' } });
      await expect(admission).resolves.toMatchObject({ gen });
    } else {
      const failure = expect(admission).rejects.toThrow('adapter rejected');
      handshake.resolve({ success: false, error: { type: 'initialize_failed', message: 'adapter rejected' } });
      await failure;
    }
    await subsequent;
    await next.adapter.teardown({} as StageOut, { gen });
    expect(h.piWrites.mock.calls).toEqual([['first'], ['next']]);
  });

  it('cancels a queued writer and releases the holder on teardown before channel', async () => {
    const first = await piAttempt('first');
    const queued = await piAttempt('queued');
    const next = await piAttempt('next');
    await first.capabilities();
    const reason = new Error('owner cancelled');
    const cancelled = queued.capabilities().catch((error: unknown) => error);
    try {
      await vi.waitFor(() => expect(h.piPrepared).toHaveBeenCalledWith('queued'));
      const subsequent = next.capabilities();
      await vi.waitFor(() => expect(h.piPrepared).toHaveBeenCalledWith('next'));
      queued.controller.abort(reason);
      expect(await cancelled).toBe(reason);
      expect(h.piWrites.mock.calls).toEqual([['first']]);
      await first.adapter.teardown({} as StageOut, { gen });
      await subsequent;
      expect(h.piWrites.mock.calls).toEqual([['first'], ['next']]);
    } finally {
      queued.controller.abort(reason);
      next.controller.abort(reason);
      await first.adapter.teardown({} as StageOut, { gen });
      await next.adapter.teardown({} as StageOut, { gen });
    }
  });

  it('fails a hung handshake at the deadline and lets the next write proceed after teardown', async () => {
    vi.useFakeTimers();
    try {
      const first = await piAttempt('first');
      const next = await piAttempt('next');
      await first.capabilities();
      const subsequent = next.capabilities();
      await vi.waitFor(() => expect(h.piPrepared).toHaveBeenCalledWith('next'));
      h.startSession.mockReturnValueOnce(new Promise(() => {}));
      const failed = expect(piChannel(first)).rejects.toThrow('Pi startup timed out');
      await vi.advanceTimersByTimeAsync(PI_STARTUP_TIMEOUT_MS);
      await failed;
      expect(h.piWrites.mock.calls).toEqual([['first']]);
      await first.adapter.teardown({ process: await processLease() } as StageOut, { gen });
      expect(h.stopAndSettle).toHaveBeenCalledWith(expect.objectContaining({ client: h.client }), 'first');
      await subsequent;
      await next.adapter.teardown({} as StageOut, { gen });
      expect(h.piWrites.mock.calls).toEqual([['first'], ['next']]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('session-life ACP leg', () => {
  it('starts platform preparation once identity is bound, before waiting for workspace or capability work', async () => {
    h.platformModel = { modelId: 'platform-model' };
    h.preparePlatform.mockReturnValueOnce(new Promise(() => {}));
    await boundAdapter();
    expect(h.preparePlatform).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's', projectId: 'p', providerId: 'claude', cwd: '/repo', platformModel: h.platformModel,
    }));
  });

  it("carries the launch's Auto mode verdict from the platform stage to the run context the menu reads", async () => {
    const verdict = { autoReviewAllowed: false, autoReviewUnavailable: true, autoReviewReason: 'taskConfig.reviewNoReviewer' };
    const command = { input: { sessionId: 's', providerId: 'claude' } };
    h.platformInjection.mockResolvedValueOnce({ command, injected: true, files: ['/given/settings'], autoReview: verdict });
    const adapter = await boundAdapter();
    const platform = await adapter.run('platform', { capabilities: { injection: { command }, facts: {} } } as never, ctx());
    expect(platform).toMatchObject({ injected: true, autoReview: verdict });
    await adapter.run('cli', { platform } as never, ctx());
    expect(h.resolvedCli).toHaveBeenCalledWith(command, verdict, expect.any(AbortSignal), ['/given/settings']);
  });

  it.each([[undefined, false], [{ write: ['/repo'] }, true]] as const)('says how the launch runs, from its plan (%s) until it ends', async (sandbox, answer) => {
    const command = { input: { sessionId: 's', providerId: 'claude' } };
    h.platformInjection.mockResolvedValueOnce({ command, injected: true });
    h.resolvedCli.mockResolvedValueOnce({ ...command, input: { ...command.input, runContext: { sandbox } } });
    const adapter = await boundAdapter();
    const platform = await adapter.run('platform', { capabilities: { injection: { command }, facts: {} } } as never, ctx());
    await adapter.run('cli', { platform } as never, ctx());
    expect(sessionLaunchSandboxed('s')).toBe(answer);
    await adapter.teardown({}, { gen: null });
    expect(sessionLaunchSandboxed('s')).toBeNull();
  });

  it('carries an early platform refusal into the existing startup failure path', async () => {
    h.platformModel = { modelId: 'platform-model' };
    h.preparePlatform.mockRejectedValueOnce(new Error('Platform access was refused'));
    const adapter = await boundAdapter();
    await expect(adapter.run('platform', {} as never, ctx())).rejects.toThrow('Platform access was refused');
  });

  it('when capability work and the ticket both fail, the ticket\'s reason is the start failure', async () => {
    h.platformModel = { modelId: 'platform-model' };
    h.preparePlatform.mockRejectedValueOnce(new Error('gugu-models:unreachable'));
    const adapter = await boundAdapter();
    await expect(adapter.run('capabilities', {} as never, ctx())).rejects.toThrow('gugu-models:unreachable');
  });

  it('settles a late platform preparation when the attempt stopped before capabilities', async () => {
    h.platformModel = { modelId: 'platform-model' };
    let finish!: (generation: string) => void;
    h.preparePlatform.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const adapter = await boundAdapter();
    await adapter.teardown({}, ctx());
    finish('prepared-generation');
    await vi.waitFor(() => expect(h.release).toHaveBeenCalledWith('s', 'prepared-generation'));
  });

  it('a stop during capability work does not wait for a ticket that never answers, and settles it by generation if it does', async () => {
    h.platformModel = { modelId: 'platform-model' };
    let finish!: (generation: string) => void;
    h.preparePlatform.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const adapter = await boundAdapter();
    await adapter.teardown({ capabilities: {} } as never, ctx());
    expect(h.release).not.toHaveBeenCalled();
    finish('prepared-generation');
    await vi.waitFor(() => expect(h.release).toHaveBeenCalledWith('s', 'prepared-generation'));
  });
  it('account closure waits for the detached ticket release while an ordinary stop still returns', async () => {
    h.platformModel = { modelId: 'platform-model' };
    const issue = Promise.withResolvers<string>(), released = Promise.withResolvers<void>();
    h.preparePlatform.mockReturnValueOnce(issue.promise);
    h.release.mockImplementationOnce(async () => { await released.promise; return undefined; });
    const adapter = await boundAdapter();
    await adapter.teardown({}, ctx());
    let drained = false;
    const closing = adapter.closureDrain!().then(() => { drained = true; });
    issue.resolve('prepared-generation');
    await vi.waitFor(() => expect(h.release).toHaveBeenCalledWith('s', 'prepared-generation'));
    expect(drained).toBe(false);
    released.resolve(); await closing;
    expect(drained).toBe(true);
  });
  it.each(['normal', 'late'] as const)('retains a rejected actual release outcome on the %s closure branch', async branch => {
    h.platformModel = { modelId: 'platform-model' };
    const issue = Promise.withResolvers<string>();
    h.preparePlatform.mockReturnValueOnce(issue.promise);
    h.release.mockRejectedValueOnce(new Error('controlled settlement refused'));
    const adapter = await boundAdapter();
    if (branch === 'normal') {
      issue.resolve('normal-generation');
      await adapter.teardown({ process: await processLease() } as StageOut, ctx());
    } else {
      await adapter.teardown({}, ctx()); issue.resolve('late-generation');
    }
    await expect(adapter.closureDrain!()).rejects.toThrow('controlled settlement refused');
  });
  it('never substitutes an unconfigured or missing generation release for closure proof', async () => {
    h.platformModel = { modelId: 'platform-model' };
    h.preparePlatform.mockResolvedValueOnce('required-generation');
    setEmdashPlatformRelease(async () => {});
    const adapter = await boundAdapter(); await adapter.teardown({}, ctx());
    await expect(adapter.closureDrain!()).rejects.toThrow('unconfirmed');
    h.preparePlatform.mockResolvedValueOnce(null);
    const missing = await boundAdapter(); await missing.teardown({}, ctx());
    await expect(missing.closureDrain!()).rejects.toThrow('unconfirmed');
  });

  it.each(['CANCELLED', 'HANDLER_ERROR', 'DISCONNECTED'])('owns a completed %s request without another admission', async code => {
    const adapter = await boundAdapter();
    h.inject.mockResolvedValueOnce({ outcome: 'started', turnId: 'request-owned',
      completion: Promise.resolve({ success: false, error: { name: 'WireError', code, message: 'request ended' } }) });
    expect(await adapter.dispatch({} as StageOut, row, ctx())).toEqual({ result: 'accepted', nativeReceiptId: 'request-owned' });
    await Promise.resolve();
    if (code === 'CANCELLED') {
      expect(h.logError).not.toHaveBeenCalled();
      expect(h.reportTurnFailure).not.toHaveBeenCalled();
    } else {
      expect(h.logError).toHaveBeenCalledExactlyOnceWith('ACP prompt completion failed',
        expect.objectContaining({ sessionId: 's', requestId: 'request-owned', error: expect.objectContaining({ code }) }));
      // The accepted row's chats hear that its turn failed.
      expect(h.reportTurnFailure).toHaveBeenCalledExactlyOnceWith(row, expect.objectContaining({ code }));
    }
  });

  it('a changed connection restarts before the row is handed over, so the engine gets it once', async () => {
    h.inject.mockResolvedValue({ outcome: 'started', turnId: 't', completion: Promise.resolve({ success: true }) });
    connectionLaunches.set('s', { providerId: 'codex', ref: { kind: 'custom', connectionId: 'c' }, route: 'r', stale: true });
    const adapter = await boundAdapter();
    // A steer goes into the running turn, which keeps the engine it started on.
    await expect(adapter.dispatch({} as StageOut, row, ctx(true))).resolves.toMatchObject({ result: 'accepted' });
    h.inject.mockClear();
    await expect(adapter.dispatch({} as StageOut, row, ctx())).resolves.toMatchObject({ result: 'channel-lost' });
    expect(h.inject).not.toHaveBeenCalled();
    await expect((await boundAdapter()).dispatch({} as StageOut, row, ctx())).resolves.toMatchObject({ result: 'accepted' });
    expect(h.inject).toHaveBeenCalledTimes(1);
  });

  it('treats worker disconnection as cancellation only after this attempt began teardown', async () => {
    const adapter = await boundAdapter();
    let complete!: (result: unknown) => void;
    h.inject.mockResolvedValueOnce({ outcome: 'started', completion: new Promise(resolve => { complete = resolve; }) });
    await adapter.dispatch({} as StageOut, row, ctx());
    await adapter.teardown({ process: await processLease() } as StageOut, { gen });
    complete({ success: false, error: { name: 'WireError', code: 'DISCONNECTED', message: 'worker stopped' } });
    await Promise.resolve();
    expect(h.logError).not.toHaveBeenCalled();
  });

  it('one exit per attempt, from whichever fact ends the session first', async () => {
    const process = await processLease();
    for (const end of [
      () => h.watchers.get('s')!({ lifecycle: 'lost' }),
      () => h.watchers.get('s')!({ lifecycle: 'closed' }),
      () => h.watchers.get('s')!(undefined),
      () => h.gone!('ACP runtime restarted'),
    ]) {
      const exits: ExitFact[] = [];
      const off = createAcpLegAdapter('s', null).onExit({ process }, exit => exits.push(exit));
      h.watchers.get('s')!({ lifecycle: 'starting' });
      end();
      h.gone?.('ACP runtime exited');
      h.watchers.get('s')?.({ lifecycle: 'lost' });
      expect(exits).toHaveLength(1);
      off();
      expect(h.watchers.has('s')).toBe(false);
    }
  });

  it("a stale lost/closed or an absence before this attempt saw the session alive is not this attempt's exit", async () => {
    const exits: ExitFact[] = [];
    createAcpLegAdapter('s', null).onExit({ process: await processLease() }, exit => exits.push(exit));
    h.watchers.get('s')!({ lifecycle: 'lost' });
    h.watchers.get('s')!(undefined);
    h.watchers.get('s')!({ lifecycle: 'closed' });
    expect(exits).toEqual([]);
  });

  it("the exit carries the runtime's own failure, so the cause survives a race with the channel failure", async () => {
    const exits: ExitFact[] = [];
    createAcpLegAdapter('s', null).onExit({ process: await processLease() }, exit => exits.push(exit));
    h.watchers.get('s')!({ lifecycle: 'starting' });
    h.watchers.get('s')!({ lifecycle: 'lost', failure: { kind: 'adapter-exit', message: 'claude exited: login required', exitCode: 1, signal: null } });
    expect(exits).toEqual([{ processExited: true, cause: { name: 'adapter-exit', message: 'claude exited: login required' }, code: 1, signal: null }]);
  });

  it('maps the worker admission: started is accepted with its turn, busy stays queued, declined is rejected, missing is a lost channel', async () => {
    const adapter = await boundAdapter();
    h.inject.mockResolvedValueOnce({ outcome: 'started', completion: Promise.resolve({ success: true, data: undefined }), turnId: 't1' });
    expect(await adapter.dispatch({} as StageOut, row, ctx())).toEqual({ result: 'accepted', nativeReceiptId: 't1' });
    h.inject.mockResolvedValueOnce({ outcome: 'busy', completion: Promise.resolve({ success: true, data: undefined }) });
    expect(await adapter.dispatch({} as StageOut, row, ctx())).toEqual({ result: 'agent-busy' });
    // A prompt the runtime queued is not one the agent took: never reported accepted.
    h.inject.mockResolvedValueOnce({ outcome: 'queued', completion: Promise.resolve({ success: true, data: undefined }), turnId: 't2' });
    await expect(adapter.dispatch({} as StageOut, row, ctx())).rejects.toThrow('queued a prompt it was told not to queue');
    h.inject.mockResolvedValueOnce({ outcome: 'declined', completion: Promise.resolve({ success: true, data: undefined }) });
    expect(await adapter.dispatch({} as StageOut, row, ctx())).toMatchObject({ result: 'rejected-before-admission' });
    // #552: the runtime no longer has the session (its executor ended before admission): no byte taken, channel lost.
    h.inject.mockResolvedValueOnce({ outcome: 'missing', completion: Promise.resolve({ success: true, data: undefined }) });
    expect(await adapter.dispatch({} as StageOut, row, ctx())).toMatchObject({ result: 'channel-lost' });
  });

  it("a row's turn decides how it is sent: prompt as-is with its own origin; the first turn rendered from the landed context", async () => {
    const adapter = await boundAdapter();
    h.inject.mockResolvedValue({ outcome: 'started', completion: Promise.resolve({ success: true, data: undefined }), turnId: 't' });
    const prompt = { ...(row as object), message: { id: 'm', text: 'hi', delivery: { queue: true } }, turn: { kind: 'prompt', origin: 'communication', hiddenContext: 'ctx' } } as never;
    await adapter.dispatch({} as StageOut, prompt, ctx());
    expect(h.inject).toHaveBeenLastCalledWith('s', 'hi', { clientMessageId: 'm', origin: 'communication', hiddenContext: 'ctx', noQueue: true });
    const first = { ...(row as object), turn: { kind: 'chat-page-first-turn' } } as never;
    await adapter.dispatch({ capabilities: { injection: { firstTurn: { kind: 'plain' } } } } as never, first, ctx());
    expect(h.inject).toHaveBeenLastCalledWith('s', 'hi', { clientMessageId: 'm', origin: 'manual', noQueue: true });
    await expect(adapter.dispatch({ capabilities: { injection: {} } } as never, first, ctx())).rejects.toThrow(/did not land/);
  });

  it.each([
    ['dm', 'human', 'manual', []], ['dm', 'agent', 'communication', [1]], ['group', 'human', 'communication', [1]],
  ] as const)('uses the %s source from a %s for admission and dispatch', async (chatKind, senderType, origin, eager) => {
    const adapter = await boundAdapter();
    const pending = { ...(row as object), kind: 'inbox-batch', state: 'queued', sources: [{ row: { chatKind, senderType, senderUserId: 'u' } }] } as never;
    expect(pendingView([pending], 'acp').eager).toEqual(eager);
    h.inject.mockResolvedValue({ outcome: 'started', completion: Promise.resolve({ success: true, data: undefined }), turnId: 't' });
    await adapter.dispatch({} as StageOut, pending, ctx());
    expect(h.inject).toHaveBeenCalledWith('s', 'hi', expect.objectContaining({ origin }));
  });

  it('rejects an unknown stored turn kind before sending it to the provider', async () => {
    const adapter = await boundAdapter();
    const stored: Pick<Parameters<typeof adapter.dispatch>[1], 'turn'> = JSON.parse(
      '{"kind":"ordinary-message","turn":{"kind":"unknown-saved-turn"}}'
    );
    const pending = { ...(row as object), turn: stored.turn } as never;
    const have = { capabilities: { injection: { firstTurn: { kind: 'plain' } } } } as never;
    const admitted = async () => ({ outcome: 'started', turnId: 'unexpected', completion: Promise.resolve({ success: true }) });
    await h.inject.withImplementation(admitted, async () => {
      await expect(adapter.dispatch(have, pending, ctx())).rejects.toThrow(TypeError);
    });
    expect(h.inject).not.toHaveBeenCalled();
  });

  it('dispatches a first slash command from only the Codex catalog the composer warmed', async () => {
    h.provider = 'codex';
    h.current = 'work';
    const adapter = await boundAdapter();
    h.inject.mockResolvedValue({ outcome: 'started', completion: Promise.resolve({ success: true }), turnId: 't' });
    const { readCodexModelCatalog } = await import('../agents/codex-subscription-catalog');
    const catalog = await vi.importActual<typeof import('../agents/harness-model-catalog')>('../agents/harness-model-catalog');
    const { resolveInputsHash } = await import('../agents/harness-model-catalog-identity');
    const inputsHash = await resolveInputsHash('codex', 'acp', '1.2.3', 'work');
    const probe = vi.fn(async () => null);
    catalog.setAcpSpawnResolver(probe);
    catalog.setCatalogStore({
      read: async () => ({ 'codex:subscription:work': { state: { ...goalCatalog, kind: 'ready' }, inputsHash, probedAt: Date.now() } }),
      write: async () => undefined,
    });
    h.lookup.mockImplementation(options => catalog.lookupHarnessModelCatalog('codex', options));
    try {
      const menu = await readCodexModelCatalog({ leg: 'acp', harnessVersion: '1.2.3' }, false);
      expect(menu).toMatchObject({ refreshing: false, state: { commands: goalCatalog.commands } });
      await adapter.dispatch(agentCardCapabilities(), agentCardTurn('/goal ship it'), ctx());
      expect(h.inject.mock.calls.map(call => [call[1].startsWith('<gugu_delivery') ? 'envelope' : call[1], call[2].origin]))
        .toEqual([['/goal ship it', 'manual'], ['envelope', 'communication']]);
      await catalog.__drainProbesForTest();
      expect(probe).not.toHaveBeenCalled();
      expect(h.lookup).toHaveBeenCalledTimes(2);

      h.current = 'personal';
      h.inject.mockClear();
      await adapter.dispatch(agentCardCapabilities(), agentCardTurn('/goal ship it'), ctx());
      expect(h.inject.mock.calls.map(call => call[2].origin)).toEqual(['communication']);
      expect(h.lookup).toHaveBeenLastCalledWith({ leg: 'acp', harnessVersion: '1.2.3', connectionId: 'personal' });
    } finally {
      await catalog.__drainProbesForTest();
      catalog.setCatalogStore(null);
      catalog.setAcpSpawnResolver(async () => null);
      h.lookup.mockReset();
    }
  });

  // gugu-dev#1644: in a group, an Agent card's first sentence that is one of the harness's commands runs as that command;
  // inside the card's envelope it would be words only. The command goes first, the envelope after it.
  it('sends an Agent card that opens with a harness command as the command, then the card\'s envelope', async () => {
    const adapter = await boundAdapter();
    h.inject.mockResolvedValue({ outcome: 'started', completion: Promise.resolve({ success: true, data: undefined }), turnId: 't' });
    const have = agentCardCapabilities();
    h.catalog = goalCatalog;

    h.inject.mockClear();
    await adapter.dispatch(have, agentCardTurn('/goal ship it'), ctx());
    expect(h.inject.mock.calls.map((call) => [call[1].startsWith('<gugu_delivery') ? 'envelope' : call[1], call[2].origin])).toEqual([
      ['/goal ship it', 'manual'], ['envelope', 'communication']]);

    // Words, a path, or a harness that advertised nothing: the card's envelope alone, as before.
    for (const [text, catalog] of [['ship it', h.catalog], ['/Users/me/a.txt look', h.catalog], ['/goal ship it', { kind: 'unknown' }]] as const) {
      h.catalog = catalog;
      h.inject.mockClear();
      await adapter.dispatch(have, agentCardTurn(text), ctx());
      expect(h.inject).toHaveBeenCalledOnce();
      expect(h.inject.mock.calls[0]![2].origin).toBe('communication');
    }
  });

  it.each([
    { outcome: 'declined', result: 'rejected-before-admission' },
    { outcome: 'missing', result: 'channel-lost' },
  ])('keeps the Agent card envelope unsent after a $outcome first command', async ({ outcome, result }) => {
    const adapter = await boundAdapter();
    h.catalog = goalCatalog;
    h.inject.mockResolvedValueOnce({ outcome, reason: 'command did not run' });

    await expect(adapter.dispatch(agentCardCapabilities(), agentCardTurn('/goal ship it'), ctx())).resolves.toMatchObject({ result });
    expect(h.inject).toHaveBeenCalledExactlyOnceWith('s', '/goal ship it', { clientMessageId: 'm:command', origin: 'manual', noQueue: true });
  });

  it('#552: only the runtime\'s typed refusal (missing) is a lost channel; a thrown refusal is the owner\'s exit', async () => {
    const adapter = await boundAdapter();
    h.inject.mockRejectedValueOnce(new Error('Session not found'));
    // The prompt may have reached the worker before it broke: not a lost channel, whatever the session reads after.
    await expect(adapter.dispatch({} as StageOut, row, ctx())).rejects.toThrow('Session not found');
  });

  it('a session that closes while its start is out is that start\'s typed failure, never a bare exit that beats it', async () => {
    const adapter = await boundAdapter();
    const process = { ...(await processLease()), client: { startSession: h.startSession } } as unknown as ProcessLease;
    const exits: ExitFact[] = [];
    adapter.onExit({ process }, exit => exits.push(exit));
    let answer!: (value: unknown) => void;
    h.startSession.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const have = { process, cli: { command: { input: { projectId: 'p' } } }, platform: { injected: false }, capabilities: {} } as never;
    const channel = adapter.run('channel', have, ctx());
    // The resume of a record the engine no longer has: the runtime session closes, then the start answers why.
    h.watchers.get('s')!({ lifecycle: 'starting' });
    h.watchers.get('s')!({ lifecycle: 'closed' });
    answer({ success: false, error: { type: 'provider_session_missing', message: 'Resource not found' } });
    await expect(channel).rejects.toMatchObject({ name: 'AcpStartFailed', data: expect.stringContaining('provider_session_missing'), awaitsPerson: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(exits).toEqual([]);
  });

  it.each(['tools listed', 'stop'] as const)('#4038: the channel is admitted only after Gugu\'s tools are listed; %s ends the wait', async (ending) => {
    const adapter = await boundAdapter();
    const process = { ...(await processLease()), client: { startSession: h.startSession } } as unknown as ProcessLease;
    h.startSession.mockResolvedValueOnce({ success: true, data: { providerSessionId: 'native' } });
    const listed = Promise.withResolvers<void>();
    const controller = new AbortController();
    const have = { process, cli: { command: { input: { providerId: 'antigravity', projectId: 'p', cwd: '/repo' } } },
      platform: { injected: false }, capabilities: { injection: { awaitToolsListed: () => listed.promise }, facts: {} } } as never;
    let admitted = false;
    const channel = adapter.run('channel', have, { gen, signal: controller.signal }).then(value => { admitted = true; return value; });
    await vi.waitFor(() => expect(h.startSession).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(admitted).toBe(false);
    if (ending === 'stop') controller.abort(new Error('owner stopped'));
    else listed.resolve();
    await expect(channel).resolves.toMatchObject({ gen });
  });

  it('#552: an exit seen while a missing dispatch is out is subsumed by the lost channel', async () => {
    const adapter = await boundAdapter();
    const process = await processLease();
    const exits: ExitFact[] = [];
    adapter.onExit({ process }, exit => exits.push(exit));
    let answer!: (value: unknown) => void;
    h.inject.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const lostDispatch = adapter.dispatch({} as StageOut, row, ctx());
    h.watchers.get('s')!({ lifecycle: 'ready' });
    h.watchers.get('s')!({ lifecycle: 'closed' });
    answer({ outcome: 'missing', completion: Promise.resolve({ success: true, data: undefined }) });
    expect(await lostDispatch).toMatchObject({ result: 'channel-lost' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(exits).toEqual([]);
  });

  it('#552: the worker going away while a dispatch is out releases the exit at once; the dispatch ends by its own rejection', async () => {
    const adapter = await boundAdapter();
    const process = await processLease();
    const exits: ExitFact[] = [];
    adapter.onExit({ process }, exit => exits.push(exit));
    let refuse!: (error: Error) => void;
    h.inject.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
    const dispatch = adapter.dispatch({} as StageOut, row, ctx());
    h.gone!('ACP runtime exited');
    expect(exits).toHaveLength(1);
    // session-wire rejects every call still out when the worker transport closes.
    refuse(Object.assign(new Error('Wire transport disconnected'), { code: 'DISCONNECTED' }));
    await expect(dispatch).rejects.toThrow('Wire transport disconnected');
    expect(exits).toHaveLength(1);
  });

  it('sends as the host decided: a steer goes into the running turn, anything else only into an idle agent; neither into the runtime queue', async () => {
    const adapter = await boundAdapter();
    h.inject.mockResolvedValue({ outcome: 'started', completion: Promise.resolve({ success: true, data: undefined }), turnId: 't' });
    await adapter.dispatch({} as StageOut, row, ctx(true));
    // Where the runtime cannot steer (it is cancelling or compacting) it says busy, and the row waits for idle.
    expect(h.inject).toHaveBeenLastCalledWith('s', 'hi', { clientMessageId: 'm', steerIfBusy: true, noQueue: true });
    await adapter.dispatch({} as StageOut, { ...(row as object), message: { id: 'm', text: 'hi', delivery: { queue: true, steerIfBusy: true } } } as never, ctx());
    expect(h.inject).toHaveBeenLastCalledWith('s', 'hi', { clientMessageId: 'm', noQueue: true });
  });

  it('reports the agent busy while its summary is not ready, and idle again after a busy refusal even if nothing changed', async () => {
    const adapter = await boundAdapter();
    const seen: boolean[] = [];
    adapter.onAgent({} as StageOut, busy => seen.push(busy));
    const summary = (lifecycle: string) => h.watchers.get('s')!({ lifecycle } as never);
    summary('working'); summary('working'); summary('ready'); summary('ready');
    expect(seen).toEqual([true, false]);
    h.inject.mockResolvedValueOnce({ outcome: 'busy', completion: Promise.resolve({ success: true, data: undefined }) });
    await adapter.dispatch({} as StageOut, row, ctx());
    summary('ready');
    expect(seen).toEqual([true, false, false]);
  });

  it('teardown uses the one ACP stop; without a process it only settles the ticket; a failed stop fails loudly', async () => {
    const process = await processLease();
    await createAcpLegAdapter('s', null).teardown({ process, platform: {} as never }, { gen });
    expect(h.stopAndSettle).toHaveBeenCalledWith(expect.objectContaining({ client: h.client }), 's');
    expect(h.release).not.toHaveBeenCalled();
    await createAcpLegAdapter('s', null).teardown({ platform: {} as never }, { gen });
    expect(h.release).toHaveBeenCalledWith('s');
    h.stopAndSettle.mockRejectedValueOnce(new Error('ACP session s did not stop: busy'));
    await expect(createAcpLegAdapter('s', null).teardown({ process }, { gen })).rejects.toThrow(/did not stop/);
  });

  it('identity: a persisted session without a provisionable identity fails the identity stage', async () => {
    await expect(createAcpLegAdapter('s', null).run('identity', {}, ctx())).rejects.toThrow(/has no gugu identity/);
    h.identity = { guguAgentUserId: 'agent-1', chatId: 'dm' };
    await expect(createAcpLegAdapter('s', null).run('identity', {}, ctx())).resolves.toEqual({ kind: 'bound', agentUserId: 'agent-1' });
  });

  it('identity: a session nothing has mounted yet (after a restart, first started by a delivery) binds at its persisted path', async () => {
    h.registered = false;
    h.identity = { guguAgentUserId: 'agent-1', chatId: 'dm' };
    await expect(createAcpLegAdapter('s', null).run('identity', {}, ctx())).resolves.toEqual({ kind: 'bound', agentUserId: 'agent-1' });
    expect(h.identityCwd).toBe('/repo');
    h.registered = true;
  });

  it('identity: a side chat is its session\'s binding, read only; an unbound session fails the fork\'s identity stage', async () => {
    const fork = { forkId: 'view-1', parentId: 's', forkFromProviderSessionId: 'native-s' };
    await expect(createAcpLegAdapter('view-1', fork).run('identity', {}, ctx())).rejects.toThrow(/session s has no gugu identity/);
    h.parentAgent = { gugu_user_id: 'agent-1' };
    await expect(createAcpLegAdapter('view-1', fork).run('identity', {}, ctx())).resolves.toEqual({ kind: 'bound', agentUserId: 'agent-1' });
  });
});

