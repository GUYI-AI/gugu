import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpClient } from '@gugu/session-core/agents/plugins';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { connectStdioAcp } from '../../../../packages/session-plugins/src/agents/helpers/acp-stdio';
import { makeAcpHarness, makeStartInput } from '../../../../packages/session-runtime/src/acp-agents/acp-test-support';
import { SessionCell } from '../../../../packages/session-runtime/src/acp-agents/session/cell';
import { AcpRuntime } from '../../../../packages/session-runtime/src/acp-agents/runtime/runtime';

// R = opening reply (or the setter acknowledgement), T = a whole table, S = a selection.
// A bar crosses the real metadata callback, after registration. An unbroken batch can
// beat registration even in two writes: the SDK awaits the reply, while updates go direct.
const orders = ['R', 'RT', 'TR', 'RS', 'SR', 'RTS', 'RST', 'TRS', 'TSR', 'SRT', 'STR'];
const across = ['R|T', 'R|S', 'R|TS', 'RT|S', 'R|ST', 'RS|T', 'TR|S', 'SR|T'];
// All permutations containing both replies with the protocol constraint R before K.
// Reports preceding the setting request still offer Full, otherwise K cannot exist.
const both = ['RKTS', 'RKST', 'RTKS', 'RSKT', 'RTSK', 'RSTK', 'TRKS', 'SRKT', 'TRSK', 'SRTK', 'TSRK', 'STRK'];
const paths = ['new', 'load', 'fork', 'ephemeral', 'live'];
const matrix = Object.entries({ open: [...orders, ...across], setter: orders, both }).flatMap(([phase, sequences]) => sequences
  .flatMap(order => (order === 'R' || order === 'R|T' || order === 'R|S' ? ['one'] : ['one', 'split'])
    .flatMap(chunk => paths.map(path => ({ phase, order, chunk, path })))));

// X = an unrelated id's complete report. L = the subsequent load returns a table of its own.
const cases = [
  ...matrix,
  ...['new', 'fork', 'ephemeral'].flatMap(path => ['RX', 'RTX'].map(order => ({ phase: 'open', order, chunk: 'one', path }))),
  { phase: 'open', order: 'TRL', chunk: 'one', path: 'fork' },
];

const line = (frame: object) => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n';
const sessionId = 'stdio-session';
const native = 'returned-id';
const update = (event: object, id = native) => line({ method: 'session/update', params: { sessionId: id, update: event } });
function options(hasFull: boolean, selected = hasFull ? 'full-access' : 'build') {
  const choices = [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }];
  if (hasFull) choices.push({ value: 'full-access', name: 'Full' });
  const model = hasFull ? 'mini' : 'pro';
  return [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: selected, options: choices },
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: model, name: model }] },
  ];
}

function wire({ phase, order, chunk, path }: typeof cases[number]) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const bridge = phase === 'both';
  const [before, after] = order.split('|');
  const ack = bridge ? order.slice(order.indexOf('K')).replace('K', 'R') : order;
  const splitLive = phase !== 'open' && path === 'live' && chunk === 'split';
  const end = ack.indexOf('R') + 1;
  let client: AcpClient;
  let notifications = 0;
  const arrived = Promise.withResolvers<void>();
  if (order === 'R') arrived.resolve();
  const settings: string[] = [];
  function write(letters: string, id?: number, initial = false) {
    if (!letters) return;
    const frames = [...letters].map(letter => {
      if (letter === 'R') return line({ id, result: { sessionId: native, configOptions: options(true, initial ? 'build' : 'full-access') } });
      if (letter === 'X') return update({ sessionUpdate: 'config_option_update', configOptions: options(false, 'plan') }, 'other-id');
      if (letter === 'T') return update({ sessionUpdate: 'config_option_update', configOptions: options(initial, 'build') });
      return update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' });
    });
    if (chunk === 'one') stdout.write(frames.join(''));
    else {
      stdout.write(frames[0]!);
      if (frames.length > 1) stdout.write(frames.slice(1).join(''));
    }
  }
  stdin.on('data', (bytes: Buffer) => {
    const { method, id, params } = JSON.parse(bytes.toString()) as { method: string; id: number; params: { value: string } };
    if (method === 'initialize') {
      stdout.write(line({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } } }));
    } else if (method === 'session/set_config_option') {
      settings.push(params.value);
      if (phase !== 'open') write(splitLive ? ack.slice(0, end) : ack, id);
      else stdout.write(line({ id, result: { configOptions: options(true, params.value) } }));
    } else if (method === 'session/load' && path === 'fork' && phase !== 'setter') {
      // A persistent fork follows its id with a load. An empty reply must not undo the reports.
      stdout.write(line({ id, result: order.endsWith('L') ? { configOptions: options(false) } : {} }));
    } else if (bridge) {
      write(order.slice(0, order.indexOf('K')), id, true);
    } else if (phase === 'setter') {
      stdout.write(line({ id, result: { sessionId: native, configOptions: options(true, 'build') } }));
    } else {
      write(before!.replace('L', ''), id);
    }
  });
  const h = makeAcpHarness({
    liveSettings: pluginRegistry.get('opencode')!.capabilities.acp.liveSettings,
    providerId: 'opencode',
    autoApproveModes: { 'read-only': { id: 'build' }, 'full-access': { id: 'full-access' } },
    acpBehavior: {
      buildSpawn: () => ({ command: 'fixture', args: [], env: {} }),
      observeSessionMetadata: async () => async () => {
        if (after) { write(after); await arrived.promise; }
      },
      connect: (_io, toClient) => connectStdioAcp({ stdin, stdout }, agent => {
        client = toClient(agent);
        return { ...client, sessionEvent(params) {
          client.sessionEvent(params);
          if (++notifications === order.replace(/[RKL|]/g, '').length) arrived.resolve();
        } };
      }),
    },
  });
  const rt = new AcpRuntime(h.deps);
  return {
    rt, settings, client: () => client, arrived: arrived.promise,
    afterAck: () => { if (splitLive) write(ack.slice(end)); },
    async close() { await rt.dispose(); stdout.end(); stdin.end(); },
  };
}

function openSession(rt: AcpRuntime, path: string, own: boolean) {
  const permissionMode = own ? 'own' : path === 'live' ? 'read-only' : 'full-access';
  const input = makeStartInput({ sessionId, providerId: 'opencode', permissionMode });
  if (path === 'new') return rt.startSession(input);
  if (path === 'fork' || path === 'ephemeral') return rt.startSession({
    ...input, forkFromProviderSessionId: 'parent-native', sourceSessionId: path === 'ephemeral' ? 'parent' : undefined,
  });
  return rt.resumeSession({ ...input, providerSessionId: native });
}

async function checkDecision(rt: AcpRuntime, client: AcpClient, automatic: boolean, conversation = sessionId) {
  const answer = client.requestPermission(decodePermissionRequest({
    sessionId: native, toolCall: { toolCallId: 'fixture', title: 'Read fixture metadata', kind: 'read' },
    options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
  }));
  const pending = rt.sessionLiveModels(conversation)!.states.state.snapshot().data.pendingPermissions;
  expect(pending).toHaveLength(automatic ? 0 : 1);
  if (!automatic) rt.resolvePermission(conversation, pending[0]!.requestId, 'reject');
  await expect(answer).resolves.toMatchObject({ outcome: { optionId: automatic ? 'allow' : 'reject' } });
}

it.each(cases)('$phase:$order:$chunk:$path', async scenario => {
  const { path, phase, order } = scenario;
  const live = path === 'live';
  const setter = phase !== 'open';
  // Observe selection alone without a startup write replacing the provider's choice.
  const own = !setter && (order.includes('S') || live);
  const sequence = phase === 'both' ? order.slice(order.indexOf('K')).replace('K', 'R') : order.replace('X', '').replace('L', 'T');
  const fullList = sequence.lastIndexOf('R') > sequence.lastIndexOf('T');
  const selected = sequence.endsWith('R') ? 'full-access' : sequence.endsWith('T') ? 'build' : 'plan';
  const auto = !own && selected === 'full-access';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
  const fixture = wire(scenario);
  const { rt, settings } = fixture;
  try {
    expect((await openSession(rt, path, own || (live && phase === 'both'))).success).toBe(true);
    if (live && setter) {
      const result = await rt.setModeOption(sessionId, 'full-access');
      // Split live calls separate the result actually returned to the user from a later selection.
      const effectiveValue = scenario.chunk === 'split' ? 'full-access' : selected;
      expect(result).toMatchObject({ success: true, data: { status: 'applied', effectiveValue } });
      fixture.afterAck();
    }
    expect(settings).toEqual(setter ? ['full-access'] : []);
    await fixture.arrived;
    vi.runOnlyPendingTimers(); // Publish the coalesced config, not a transient earlier snapshot.
    const state = rt.sessionLiveModels(sessionId)!.states.config.snapshot().data;
    expect(state.modeOptions?.available.map(m => m.id)).toEqual(fullList ? ['build', 'plan', 'full-access'] : ['build', 'plan']);
    expect(state.modeOptions?.selected).toBe(selected);
    expect(state.modelOptions?.selected).toBe(fullList ? 'mini' : 'pro');
    expect(JSON.stringify(rt.getChatHistory(sessionId)).includes('full-access-unavailable')).toBe(!auto && !own && !live);
    await checkDecision(rt, fixture.client(), auto);
    if (live && !setter) await expect(rt.setModeOption(sessionId, 'build')).resolves.toMatchObject({
      success: true, data: { effectiveValue: 'build' },
    });
  } finally {
    timer.mockRestore();
    await fixture.close();
    vi.useRealTimers();
  }
});

// All peers intentionally return the same native ID. No real tool is run.
type Trial = 'table' | 'selection' | 'both' | 'parallel' | 'failure' | 'cancel' | 'drain' | 'capacity' | 'overflow';
function loadBoundary(trial: Trial, path: string) {
  const peers: { client: AcpClient; report: (data: string) => Promise<void>; targets: string[] }[] = [];
  const pending = Promise.withResolvers<void>();
  const sessions = makeAcpHarness({
    liveSettings: pluginRegistry.get('opencode')!.capabilities.acp.liveSettings,
    providerId: 'opencode',
    autoApproveModes: { 'read-only': { id: 'build' }, 'full-access': { id: 'full-access' } },
    acpBehavior: {
      buildSpawn: () => ({ command: 'fixture', args: [], env: {} }),
      connect: (_io, toClient) => {
        const index = peers.length;
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const send = (frames: string) => { stdout.write(frames); };
        const targets: string[] = [];
        const first = index === 0;
        const response = options(trial === 'parallel' && !first);
        sessions.lastChild.onExit(() => { stdout.end(); stdin.end(); });
        stdin.on('data', (data: Buffer) => {
          const { method, id, params } = JSON.parse(data.toString()) as { method: string; id: number; params: { value: string; sessionId: string } };
          const reply = (result: object) => line({ id, result });
          if (method === 'initialize') return send(reply({ protocolVersion: 1,
            agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } }));
          if (method === 'session/set_config_option') {
            targets.push(params.sessionId);
            return send(reply({ configOptions: options(false, params.value) }));
          }
          const fresh = method === 'session/new' || (method === 'session/fork' && path === 'ephemeral');
          if (first && (fresh || method === 'session/load')) {
            if (trial === 'cancel') { send(foreign('table')); pending.resolve(); return; }
            if (trial === 'failure') return send(foreign('selection') + line({ id, error: { code: -32603, message: 'fixture unavailable' } }));
          }
          if (fresh) {
            return send(reply({ sessionId: native, configOptions: response }));
          }
          if (method === 'session/fork') return send((first ? earlyReports(trial) : '') + reply({ sessionId: native }));
          if (method !== 'session/load') return send(reply({}));
          const answer = reply({ configOptions: response });
          if (first && trial === 'parallel') pending.resolve();
          send(answer + foreign(trial));
        });
        return connectStdioAcp({ stdin, stdout }, agent => {
          const client = toClient(agent);
          let arrived: (() => void) | undefined;
          peers.push({ client, targets, report: data => new Promise<void>(resolve => {
            let left = data.trim().split('\n').length;
            arrived = () => { if (--left === 0) resolve(); };
            send(data);
          }) });
          return { ...client, sessionEvent(params) { client.sessionEvent(params); arrived?.(); } };
        });
      },
    },
  });
  return { peers, rt: new AcpRuntime(sessions.deps), pending: pending.promise };
}

function earlyReports(trial: Trial) {
  const early = update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' });
  if (trial === 'capacity' || trial === 'overflow') {
    const reports = (early + foreign('selection')).repeat(128);
    return reports + (trial === 'overflow' ? early : '');
  }
  return trial === 'drain' ? early : '';
}

function foreign(trial: Trial) {
  const table = update({ sessionUpdate: 'config_option_update', configOptions: options(true, 'plan') }, 'other-id');
  const selection = update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }, 'other-id');
  return trial === 'table' ? table : trial === 'selection' ? selection : trial === 'both' ? table + selection : '';
}

const boundaries = [
  ...(['table', 'selection', 'both', 'failure', 'cancel'] as const).flatMap(trial => ['load', 'fork'].map(path => ({ trial, path }))),
  ...(['failure', 'cancel'] as const).flatMap(trial => ['new', 'ephemeral'].map(path => ({ trial, path }))),
  ...(['drain', 'capacity', 'overflow'] as const).map(trial => ({ trial, path: 'fork' })),
  { trial: 'parallel' as const, path: 'load' },
];

it.each(boundaries)('registration: $path $trial', async ({ trial, path }) => {
  const { rt, pending, peers } = loadBoundary(trial, path);
  const start = (id = sessionId) => {
    const input = makeStartInput({ sessionId: id, providerId: 'opencode', permissionMode: 'full-access' });
    // Retry a failed replay on new: no subsequent load may mask a leaked loading marker.
    if (path === 'new' || (trial === 'drain' && peers.length)) return rt.startSession(input);
    if (path === 'load') return rt.startSession({ ...input, providerSessionId: native });
    return rt.startSession({ ...input, forkFromProviderSessionId: 'parent-native', sourceSessionId: path === 'ephemeral' ? 'parent' : undefined });
  };
  const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    if (['failure', 'cancel', 'drain', 'overflow'].includes(trial)) {
      if (trial === 'drain') {
        const push = SessionCell.prototype.push;
        vi.spyOn(SessionCell.prototype, 'push').mockImplementation(function (this: SessionCell, event, submitted) {
          if (event.kind === 'mode_selected') throw new Error('fixture drain');
          return push.call(this, event, submitted);
        });
      }
      const first = start();
      if (trial === 'cancel') { await pending; await rt.stopSession(sessionId); }
      const failed = await first;
      expect(failed).toMatchObject({ success: false });
      if (trial === 'overflow') expect(JSON.stringify(failed)).toContain('Too many configuration reports');
      if (trial === 'drain') {
        vi.mocked(SessionCell.prototype.push).mockRestore();
        expect(JSON.stringify(failed)).toContain('fixture drain');
      }
    }
    const ids = trial === 'parallel' ? [sessionId, 'second'] : [sessionId];
    const expectedPeers = peers.length + ids.length;
    const starts = [start()];
    if (trial === 'parallel') { await pending; starts.push(start('second')); }
    const results = await Promise.all(starts);
    expect(peers).toHaveLength(expectedPeers);
    for (const [i, id] of ids.entries()) {
      const peer = peers[peers.length - ids.length + i]!;
      expect.soft(results[i]).toMatchObject({ success: true, data: { providerSessionId: native } });
      // Repeat the unknown ID after load has settled, then publish the coalesced state.
      await peer.report(foreign(trial) || foreign('both'));
      vi.runOnlyPendingTimers();
      const state = rt.sessionLiveModels(id)!.states.config.snapshot().data;
      expect.soft(state.modeOptions?.available.map(m => m.id)).toEqual(i ? ['build', 'plan', 'full-access'] : ['build', 'plan']);
      expect.soft(state.modeOptions?.selected).toBe(i ? 'full-access' : 'build');
      expect.soft(state.modelOptions?.selected).toBe(i ? 'mini' : 'pro');
      expect.soft(JSON.stringify(rt.getChatHistory(id)).includes('full-access-unavailable')).toBe(!i);
      await checkDecision(rt, peer.client, Boolean(i), id);
      expect(await rt.setModeOption(id, 'plan')).toMatchObject({ success: true, data: { effectiveValue: 'plan' } });
      expect(peer.targets.at(-1)).toBe(native);
    }
  } finally {
    timer.mockRestore();
    if (trial === 'drain') vi.restoreAllMocks();
    vi.useRealTimers();
    await rt.dispose();
  }
});

// The missing target and its replacement share one process and cell. No real tool is run.
it.each([
  ['load', 'silent'], ['resume', 'silent'], ['fork', 'silent'],
  ['load', 'early'], ['resume', 'early'], ['load', 'reply'], ['load', 'modes'],
])('never-ran %s: same-attempt replacement (%s)', async (path, replacement) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const prompts: unknown[] = [];
  const sent = Promise.withResolvers<void>();
  const methods: string[] = [];
  let client!: AcpClient;
  stdin.on('data', (data: Buffer) => {
    const { method, id, params } = JSON.parse(data.toString()) as { method: string; id: number; params: { sessionId: string; prompt: unknown } };
    methods.push(method);
    const reply = (result: object) => line({ id, result });
    if (method === 'initialize') {
      stdout.write(reply({ protocolVersion: 1, agentCapabilities: {
        loadSession: path !== 'resume', sessionCapabilities: { resume: {}, fork: {} },
      } }));
    } else if (method === 'session/' + path) {
      stdout.write(update({ sessionUpdate: 'config_option_update', configOptions: options(true, 'build') }, 'old')
        + update({ sessionUpdate: 'current_mode_update', currentModeId: 'full-access' }, 'old')
        + line({ id, error: { code: -32002, message: 'Resource not found' } }));
    } else if (method === 'session/new') {
      const early = replacement === 'early' ? update({ sessionUpdate: 'config_option_update', configOptions: options(false) }) : '';
      const modes = { currentModeId: 'build', availableModes: [{ id: 'build', name: 'Build' }] };
      stdout.write(early + reply({
        sessionId: native,
        ...(replacement === 'reply' && { configOptions: options(true) }),
        ...(replacement === 'modes' && { modes }),
      }));
    } else if (method === 'session/set_config_option') {
      stdout.write(reply({ configOptions: options(false) }));
    } else if (method === 'session/prompt') {
      prompts.push([params.sessionId, params.prompt]);
      stdout.write(reply({ stopReason: 'end_turn' }));
      sent.resolve();
    } else stdout.write(reply({}));
  });
  const h = makeAcpHarness({
    liveSettings: pluginRegistry.get('opencode')!.capabilities.acp.liveSettings,
    providerId: 'opencode',
    autoApproveModes: { 'read-only': { id: 'build' }, 'full-access': { id: 'full-access' } },
    acpBehavior: {
      buildSpawn: () => ({ command: 'fixture', args: [], env: {} }),
      connect: (_io, toClient) => connectStdioAcp({ stdin, stdout }, agent => {
        client = toClient(agent);
        return client;
      }),
    },
  });
  const rt = new AcpRuntime(h.deps);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const opened = await rt.startSession(makeStartInput({
      sessionId, providerId: 'opencode', providerSessionId: 'old', freshIfProviderSessionMissing: true,
      permissionMode: 'full-access', initialQueue: [{ text: 'queued once', origin: 'manual' }],
      ...(path === 'fork' ? { forkFromProviderSessionId: 'old', forkKeepsAgent: true } : {}),
    }));
    expect(opened).toMatchObject({ success: true, data: { providerSessionId: native } });
    expect(methods).not.toContain('session/set_config_option');
    await sent.promise;
    vi.runOnlyPendingTimers();
    expect(methods).toEqual(['initialize', 'session/' + path, 'session/new', 'session/prompt']);
    expect(prompts).toEqual([[native, [{ type: 'text', text: 'queued once' }]]]);
    expect(rt.getSessionState(sessionId).queuedPrompts).toEqual([]);
    const config = rt.sessionLiveModels(sessionId)!.states.config.snapshot().data;
    const full = replacement === 'reply';
    if (replacement === 'silent') expect.soft(config.modeOptions).toBeNull();
    else expect.soft(config.modeOptions?.selected).toBe(full ? 'full-access' : 'build');
    if (replacement === 'silent' || replacement === 'modes') expect.soft(config.modelOptions).toBeNull();
    else expect.soft(config.modelOptions?.selected).toBe(full ? 'mini' : 'pro');
    expect.soft(JSON.stringify(rt.getChatHistory(sessionId)).includes('full-access-unavailable')).toBe(!full);
    await checkDecision(rt, client, full);
  } finally {
    vi.useRealTimers();
    await rt.dispose();
    stdout.end();
    stdin.end();
  }
});
