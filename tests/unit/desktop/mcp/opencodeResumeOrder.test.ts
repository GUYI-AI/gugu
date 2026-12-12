import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpClient } from '@gugu/session-core/agents/plugins';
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
])('resumes OpenCode in stdio arrival order: %s, %s', async (order, chunking) => {
  let client: AcpClient;
  // Keep the two back-to-back lines in a single work slice regardless of CI load.
  const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const h = makeAcpHarness({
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
  const sessionId = 'resume-stdio';
  const line = (data: object) => JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n';
  const full = order === 'update first';
  stdin.on('data', (bytes: Buffer) => {
    const { method, id } = JSON.parse(bytes.toString()) as { method: string; id: number };
    if (method === 'initialize') {
      stdout.write(line({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }));
    } else if (method === 'session/load') {
      const reply = line({ id, result: { configOptions: configOptions(true) } });
      const notification = line({ method: 'session/update', params: {
        sessionId: 'existing', update: { sessionUpdate: 'config_option_update', configOptions: configOptions(false) },
      } });
      const lines = full ? [notification, reply] : [reply, notification];
      if (chunking === 'one write') stdout.write(lines.join(''));
      else for (const frame of lines) stdout.write(frame);
    }
  });
  try {
    const result = await rt.resumeSession({
      ...makeStartInput({ sessionId, providerId: 'opencode', permissionMode: 'full-access' }),
      providerSessionId: 'existing',
    });
    expect(result.success).toBe(true);
    const live = rt.sessionLiveModels(sessionId)!.states;
    const menu = live.config.snapshot().data.modeOptions;
    expect.soft(menu?.available.map(mode => mode.id)).toEqual(full ? ['build', 'plan', 'full-access'] : ['build', 'plan']);
    expect.soft(menu?.selected).toBe(full ? 'full-access' : 'build');
    expect(JSON.stringify(rt.getChatHistory(sessionId)).includes('full-access-unavailable')).toBe(!full);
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
