import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpClient } from '@gugu/session-core/agents/plugins';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { connectStdioAcp } from '../../../../packages/session-plugins/src/agents/helpers/acp-stdio';
import { makeAcpHarness, makeStartInput } from '../../../../packages/session-runtime/src/acp-agents/acp-test-support';
import { AcpRuntime } from '../../../../packages/session-runtime/src/acp-agents/runtime/runtime';

function configOptions(full: boolean) {
  const options = [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }];
  if (full) options.push({ value: 'full-access', name: 'Full' });
  return [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: full ? 'full-access' : 'build', options }];
}

it.each([
  ['reply first', 'one write'], ['reply first', 'split writes'],
  ['update first', 'one write'], ['update first', 'split writes'],
  ['new', 'during metadata'], ['fork', 'during metadata'],
  ['startup setter', 'one write'], ['live setter', 'one write'], ['live setter', 'new table'],
  ['selection only', 'one write'],
])('uses OpenCode configuration in stdio arrival order: %s, %s', async (order, chunking) => {
  let client: AcpClient;
  // Keep the two back-to-back lines in a single work slice regardless of CI load.
  const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const open = order === 'new' || order === 'fork';
  const delivered = Promise.withResolvers<void>();
  const h = makeAcpHarness({
    liveSettings: pluginRegistry.get('opencode')!.capabilities.acp.liveSettings,
    providerId: 'opencode',
    autoApproveModes: { 'read-only': { id: 'build' }, 'full-access': { id: 'full-access' } },
    acpBehavior: {
      buildSpawn: () => ({ command: 'fixture', args: [], env: {} }),
      // After the new session id is registered, let the real notification land before metadata returns.
      observeSessionMetadata: async () => async () => {
        if (!open) return;
        stdout.write(updateTable);
        await delivered.promise;
      },
      connect: (_io, toClient) => connectStdioAcp({ stdin, stdout }, agent => {
        client = toClient(agent);
        return { ...client, sessionEvent(params) { client.sessionEvent(params); delivered.resolve(); } };
      }),
    },
  });
  const rt = new AcpRuntime(h.deps);
  const sessionId = 'resume-stdio';
  const line = (data: object) => JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n';
  const full = order === 'update first';
  const setter = order.endsWith('setter');
  const replacesTable = chunking === 'new table';
  const ask = order === 'selection only' || order === 'live setter';
  const selectBuild = line({ method: 'session/update', params: {
    sessionId: 'existing', update: { sessionUpdate: 'current_mode_update', currentModeId: 'build' },
  } });
  const updateTable = line({ method: 'session/update', params: {
    sessionId: 'existing', update: { sessionUpdate: 'config_option_update', configOptions: configOptions(false) },
  } });
  const writes: string[] = [];
  stdin.on('data', (bytes: Buffer) => {
    const { method, id, params } = JSON.parse(bytes.toString()) as { method: string; id: number; params: { value: string } };
    if (method === 'initialize') {
      stdout.write(line({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } } }));
    } else if (method === 'session/new' || method === 'session/fork') {
      stdout.write(line({ id, result: { sessionId: 'existing', configOptions: configOptions(true) } }));
    } else if (method === 'session/set_config_option') {
      writes.push(params.value);
      stdout.write(line({ id, result: { configOptions: configOptions(true) } }) + (replacesTable ? updateTable : selectBuild));
    } else if (method === 'session/load' && setter) {
      const options = configOptions(true);
      options[0]!.currentValue = 'build';
      stdout.write(line({ id, result: { configOptions: options } }));
    } else if (method === 'session/load' && order === 'selection only') {
      const options = configOptions(false);
      options[0]!.currentValue = 'plan';
      options.push({ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'mini', options: [{ value: 'mini', name: 'Mini' }] });
      stdout.write(line({ id, result: { configOptions: options } }) + selectBuild);
    } else if (method === 'session/load') {
      const reply = line({ id, result: { configOptions: configOptions(true) } });
      const lines = full ? [updateTable, reply] : [reply, updateTable];
      if (chunking === 'one write') stdout.write(lines.join(''));
      else for (const frame of lines) stdout.write(frame);
    }
  });
  try {
    const input = makeStartInput({ sessionId, providerId: 'opencode', permissionMode: ask ? 'read-only' : 'full-access' });
    const result = open
      ? await rt.startSession(order === 'fork' ? { ...input, sourceSessionId: 'parent', forkFromProviderSessionId: 'other' } : input)
      : await rt.resumeSession({ ...input, providerSessionId: 'existing' });
    expect(result.success).toBe(true);
    const live = rt.sessionLiveModels(sessionId)!.states;
    if (order === 'live setter') {
      await expect(rt.setModeOption(sessionId, 'full-access')).resolves.toMatchObject({
        success: true, data: { status: 'applied', effectiveValue: 'build' },
      });
    }
    if (order === 'selection only') expect(live.config.snapshot().data.modelOptions?.selected).toBe('mini');
    expect(writes).toEqual(setter ? ['full-access'] : []);
    const menu = live.config.snapshot().data.modeOptions;
    expect.soft(menu?.available.map(mode => mode.id)).toEqual(full || (setter && !replacesTable) ? ['build', 'plan', 'full-access'] : ['build', 'plan']);
    expect.soft(menu?.selected).toBe(full ? 'full-access' : 'build');
    expect(JSON.stringify(rt.getChatHistory(sessionId)).includes('full-access-unavailable')).toBe(!full && !ask);
    const answer = client!.requestPermission(decodePermissionRequest({
      sessionId: 'existing',
      toolCall: { toolCallId: 'fixture', title: 'Read fixture metadata', kind: 'read' },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }));
    const pending = live.state.snapshot().data.pendingPermissions;
    expect(pending).toHaveLength(full ? 0 : 1);
    if (!full) rt.resolvePermission(sessionId, pending[0]!.requestId, 'reject-once');
    await expect(answer).resolves.toMatchObject({ outcome: { optionId: full ? 'allow-once' : 'reject-once' } });
  } finally {
    timer.mockRestore();
    await rt.dispose();
    stdout.end();
    stdin.end();
  }
});
