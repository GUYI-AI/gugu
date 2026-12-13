import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpClient } from '@gugu/session-core/agents/plugins';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { connectStdioAcp } from '../../../../packages/session-plugins/src/agents/helpers/acp-stdio';
import { makeAcpHarness, makeStartInput } from '../../../../packages/session-runtime/src/acp-agents/acp-test-support';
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

async function checkDecision(rt: AcpRuntime, client: AcpClient, automatic: boolean) {
  const answer = client.requestPermission(decodePermissionRequest({
    sessionId: native, toolCall: { toolCallId: 'fixture', title: 'Read fixture metadata', kind: 'read' },
    options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
  }));
  const pending = rt.sessionLiveModels(sessionId)!.states.state.snapshot().data.pendingPermissions;
  expect(pending).toHaveLength(automatic ? 0 : 1);
  if (!automatic) rt.resolvePermission(sessionId, pending[0]!.requestId, 'reject');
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
