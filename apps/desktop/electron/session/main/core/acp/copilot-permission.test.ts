import { isOk } from '@gugu/session-shared';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { expect, it } from 'vitest';
import { makeAcpHarness, makeStartInput } from '../../../../../../../packages/session-runtime/src/acp-agents/acp-test-support';
import { AcpRuntime } from '../../../../../../../packages/session-runtime/src/acp-agents/runtime/runtime';

const mode = (name: string) => `https://agentclientprotocol.com/protocol/session-modes#${name}`;
/** What @github/copilot 1.0.124 reports on `session/new`. */
const reported = (allowAll: string) => [
  { id: 'mode', name: 'Mode', category: 'mode' as const, type: 'select' as const, currentValue: mode('agent'),
    options: ['agent', 'plan', 'autopilot'].map((name) => ({ value: mode(name), name })) },
  { id: 'allow_all', name: 'Permissions', category: 'permissions' as never, type: 'select' as const, currentValue: allowAll,
    options: [['off', 'Manual'], ['auto', 'Assisted'], ['on', 'Allow All']].map(([value, name]) => ({ value: value!, name: name! })) },
];

async function open(permissionMode: 'full-access' | 'edit' | 'read-only') {
  const { acp, autoApprove } = pluginRegistry.get('copilot')!.capabilities;
  const h = makeAcpHarness({ providerId: 'copilot', autoApprove: 'supported', liveSettings: acp.liveSettings, bundleAutonomy: 'none' });
  Object.assign(h.deps.agentHost.get('copilot')!.capabilities.autoApprove, autoApprove);
  h.agent.newSession.mockResolvedValueOnce({ sessionId: 'native', configOptions: reported('off'), modes: { currentModeId: mode('agent'), availableModes: [{ id: mode('agent'), name: 'Agent' }] } });
  h.agent.setSessionConfigOption.mockImplementation(async (request: { value: unknown }) => ({ configOptions: reported(String(request.value)) }));
  const rt = new AcpRuntime(h.deps);
  const started = await rt.startSession({ ...makeStartInput({ sessionId: 's', providerId: 'copilot' }), permissionMode });
  const shown = () => rt.sessionLiveModels('s')!.states.config.snapshot().data.modeOptions;
  return { h, rt, started, shown };
}

// Off in settings, 「默认自动批准」 asks for `edit`; Copilot has no such tier and runs in the stricter one.
it.each([['edit', 'off'], ['read-only', 'off'], ['full-access', 'on']] as const)('starts in %s with Copilot\'s own permission at %s', async (tier, value) => {
  const { rt, started, shown } = await open(tier);
  expect(isOk(started)).toBe(true);
  expect(shown()).toMatchObject({ configId: 'allow_all', selected: value });
  await rt.dispose();
});

it('changes the permission in a running session, and a change of working mode is not one', async () => {
  const { h, rt, shown } = await open('read-only');
  expect(isOk(await rt.setModeOption('s', 'on'))).toBe(true);
  expect(h.agent.setSessionConfigOption).toHaveBeenLastCalledWith({ sessionId: 'native', configId: 'allow_all', value: 'on' });
  h.agent.capturedClient!.sessionEvent({ sessionId: 'native', event: { kind: 'mode_selected', modeId: mode('plan') } } as never);
  expect(shown()?.selected).toBe('on');
  await rt.dispose();
});
