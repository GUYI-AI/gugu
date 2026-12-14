import { expect, it } from 'vitest';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { makeAcpHarness, makeStartInput } from '../../../../../../../packages/session-runtime/src/acp-agents/acp-test-support';
import { AcpRuntime } from '../../../../../../../packages/session-runtime/src/acp-agents/runtime/runtime';

const reported = (currentValue: string) => [{
  id: 'mode', name: 'Mode', category: 'mode' as const, type: 'select' as const, currentValue,
  options: ['build', 'full-access'].map(value => ({ value, name: value })),
}];

async function open(harnessVersion: string, permissionMode: 'read-only' | 'full-access' | 'own') {
  const provider = pluginRegistry.get('opencode')!;
  const { acp, autoApprove } = provider.capabilities;
  const { env } = provider.behavior.sessionBundle!.materialize(
    { surface: 'acp', lifecycle: 'fresh', cwd: '/fixture', harnessVersion },
    { autonomy: { permissionMode }, env: { GUGU_HOME: '/fixture' }, mcpServers: [], packages: [], promptBlocks: {}, model: null },
  );
  const h = makeAcpHarness({ providerId: 'opencode', autoApproveModes: autoApprove.modes, liveSettings: acp.liveSettings });
  // Production adapter and runtime; keep transport and process execution in the harness.
  const behavior = h.deps.agentHost.resolveAcp('opencode')!.behavior;
  Object.assign(behavior, provider.behavior.acp, { connect: behavior.connect, buildSpawn: behavior.buildSpawn });
  h.agent.newSession.mockResolvedValueOnce({ sessionId: 'native', configOptions: reported('build') });
  h.agent.setSessionConfigOption.mockImplementation(async ({ value }) => ({ configOptions: reported(String(value)) }));
  const rt = new AcpRuntime(h.deps);
  await expect(rt.startSession(makeStartInput({ sessionId: 's', providerId: 'opencode', permissionMode,
    capabilitySpawnEnv: env }))).resolves.toMatchObject({ success: true });
  h.agent.setSessionConfigOption.mockClear();
  return { rt, agent: h.agent, config: JSON.parse(env.OPENCODE_CONFIG_CONTENT!) };
}

it('asks to restart before entering Full on a 1.x process with restricted subagents; cancellation leaves it usable', async () => {
  const { rt, agent, config } = await open('1.19.6', 'read-only');
  try {
    expect(config.permission).toMatchObject({ edit: 'ask', bash: 'ask' });
    for (const name of ['general', 'explore']) expect(config.agent[name].permission).toMatchObject({ edit: 'deny', bash: 'deny' });
    await expect(rt.setModeOption('s', 'full-access')).resolves.toMatchObject({
      success: true, data: { status: 'restart_required', channel: 'reload-session', requestedValue: 'full-access', launchPermissions: true },
    });
    expect(agent.setSessionConfigOption).not.toHaveBeenCalled();
    expect(rt.sessionLiveModels('s')!.states.config.snapshot().data.modeOptions?.selected).toBe('build');
    await expect(rt.setModeOption('s', 'build')).resolves.toMatchObject({ success: true, data: { status: 'applied' } });
  } finally { await rt.dispose(); }
});

it('keeps a 1.x own process live when Full is selected', async () => {
  const { rt, agent } = await open('1.19.6', 'own');
  try {
    await expect(rt.setModeOption('s', 'full-access')).resolves.toMatchObject({ success: true, data: { status: 'applied' } });
    expect(agent.setSessionConfigOption).toHaveBeenCalledTimes(1);
  } finally { await rt.dispose(); }
});

it('a fresh Full process has no stale subagent denial and its restricted primary still gates tasks', async () => {
  const { rt, config } = await open('1.19.6', 'full-access');
  try {
    expect(rt.sessionLiveModels('s')!.states.config.snapshot().data.modeOptions?.selected).toBe('full-access');
    expect(config.agent.general).toBeUndefined();
    expect(config.agent.explore).toBeUndefined();
    expect(config.agent.build.permission).toMatchObject({ edit: 'ask', bash: 'ask', task: 'deny' });
    await expect(rt.setModeOption('s', 'build')).resolves.toMatchObject({ success: true, data: { status: 'applied' } });
    await expect(rt.setModeOption('s', 'full-access')).resolves.toMatchObject({ success: true, data: { status: 'applied' } });
  } finally { await rt.dispose(); }
});

it('keeps the 2.x switch live', async () => {
  const { rt, agent } = await open('2.4.3', 'read-only');
  try {
    await expect(rt.setModeOption('s', 'full-access')).resolves.toMatchObject({ success: true, data: { status: 'applied' } });
    expect(agent.setSessionConfigOption).toHaveBeenCalledWith({ sessionId: 'native', configId: 'mode', value: 'full-access' });
  } finally { await rt.dispose(); }
});
