import { isOk } from '@gugu/session-shared';
import { expect, it } from 'vitest';
import { makeAcpHarness, makeStartInput } from '../acp-test-support';
import { AcpRuntime } from './runtime';

/** `IAcpBehavior.withheldCommands`: such a command is neither offered nor handed to the agent, however it is typed. */
it('offers and sends no command the agent plugin withholds', async () => {
  const h = makeAcpHarness();
  const provider = h.deps.agentHost.resolveAcp('claude');
  if (!provider) throw new Error('test provider missing');
  provider.behavior.withheldCommands = ['allow-all', 'yolo'];
  const rt = new AcpRuntime(h.deps);
  h.agent.newSession.mockResolvedValueOnce({
    sessionId: 'session-1',
    availableCommands: ['review', 'allow-all'].map((name) => ({ name, description: name, input: null })),
  });
  expect(isOk(await rt.startSession(makeStartInput({ sessionId: 'withheld' })))).toBe(true);
  const listed = rt.sessionLiveModels('withheld')?.states.config.snapshot().data.availableCommands ?? [];
  expect(listed.map((command) => command.name)).toEqual(['review']);

  // `/yolo` is an alias the agent never lists; arguments, case and leading space do not make a command another one.
  for (const text of ['/allow-all', '/allow-all on', '/ALLOW-ALL', '  /allow-all', '/yolo', '/yolo\nthen go on']) {
    expect(await rt.sendPrompt('withheld', { text }), text)
      .toMatchObject({ success: false, error: { message: 'permission_command_withheld' } });
  }
  expect(h.agent.prompt).not.toHaveBeenCalled();

  for (const text of ['/allow-all-files', 'what does /allow-all do?']) {
    expect(isOk(await rt.sendPrompt('withheld', { text })), text).toBe(true);
  }
  await rt.dispose();
});
