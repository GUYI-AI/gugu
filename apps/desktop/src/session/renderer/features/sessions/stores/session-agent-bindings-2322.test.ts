import { afterEach, expect, test } from 'vitest';
import { sessionAgentBindings } from './session-agent-bindings';
import { removeDeviceSessions, updateDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory';

/**
 * gugu-dev#2322: a just-created agent on **this** machine held two sidebar rows while its identity event was late —
 * the one list could not see that the task's conversation was already listed, so it drew the task again.
 *
 * The identity is on the session's own directory row the whole time (`agent.userId`). These pin that the bindings table
 * reads it from there, for every machine's rows including this one, with no identity event and no shell port.
 */

afterEach(() => { removeDeviceSessions('this-machine'); });

test('a directory row carries the binding, with no identity event', () => {
  updateDeviceSessions('this-machine', { cached: false, sessions: [
    { conversationId: 'conv-fresh', agent: { userId: 'agent-7' } } as never,
  ] });
  sessionAgentBindings.start();
  expect(sessionAgentBindings.bindingFor('conv-fresh')?.agentUserId).toBe('agent-7');
});

test('a row whose agent lands later is adopted when the directory changes', () => {
  sessionAgentBindings.start();
  updateDeviceSessions('this-machine', { cached: false, sessions: [
    { conversationId: 'conv-later' } as never,
  ] });
  expect(sessionAgentBindings.bindingFor('conv-later')).toBeUndefined();
  updateDeviceSessions('this-machine', { cached: false, sessions: [
    { conversationId: 'conv-later', agent: { userId: 'agent-9' } } as never,
  ] });
  expect(sessionAgentBindings.bindingFor('conv-later')?.agentUserId).toBe('agent-9');
});

test('a row with no agent is no binding at all: such a task must keep its own row (#2548)', () => {
  updateDeviceSessions('this-machine', { cached: false, sessions: [
    { conversationId: 'conv-none' } as never,
  ] });
  sessionAgentBindings.start();
  expect(sessionAgentBindings.bindingFor('conv-none')).toBeUndefined();
});
