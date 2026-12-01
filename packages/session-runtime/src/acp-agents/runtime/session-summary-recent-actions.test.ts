import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { decodeSessionUpdate, type SessionSummary } from '@gugu/session-core/acp';
import { isOk } from '@gugu/session-shared';
import { describe, expect, it, vi } from 'vitest';
import { makeAcpHarness, makeStartInput, untilSessionSummary } from '../acp-test-support';
import { AcpRuntime } from './runtime';

/** The status of the row for `toolCallId` anywhere in a published turn (rows may sit inside tool groups). */
function toolStatus(node: unknown, toolCallId: string): unknown {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = toolStatus(child, toolCallId);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof node !== 'object' || node === null) return undefined;
  const record = node as Record<string, unknown>;
  if (record.toolCallId === toolCallId && 'status' in record) return record.status;
  for (const value of Object.values(record)) {
    const found = toolStatus(value, toolCallId);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The session summary's `recentActions` / `lastActionAt` (session-manager `recentActionsForSummary` over the live turn's
 * tool rows). Pins what the summary says, so the collector can move between files without anyone noticing.
 */
describe('session summary recent actions', () => {
  it('lists each live tool call once, in order, and stamps the newest', async () => {
    const h = makeAcpHarness();
    const rt = new AcpRuntime(h.deps);
    const sessionId = 'conv-recent-actions';
    const started = await rt.startSession(makeStartInput({ sessionId }));
    expect(isOk(started)).toBe(true);
    const client = h.client();
    const providerSessionId = 'session-1';
    const summary = () => rt.sessionsListLiveModel().states.list.snapshot().data[sessionId] as SessionSummary | undefined;

    let finish!: (value: { stopReason: 'end_turn' }) => void;
    h.agent.prompt = vi.fn(() => new Promise<{ stopReason: 'end_turn' }>((resolve) => { finish = resolve; }));
    const prompt = rt.sendPrompt(sessionId, { text: 'look around' });
    const live = rt.sessionLiveModels(sessionId);
    if (!live) throw new Error('expected live models');
    try {
      const before = Date.now();
      await client.sessionEvent({ sessionId: providerSessionId, event: decodeSessionUpdate({
        sessionUpdate: 'tool_call', toolCallId: 'run-1', title: 'ls', kind: 'execute', status: 'in_progress',
      } as SessionUpdate) });
      await client.sessionEvent({ sessionId: providerSessionId, event: decodeSessionUpdate({
        sessionUpdate: 'tool_call', toolCallId: 'find-1', title: 'needle', kind: 'search', status: 'in_progress',
      } as SessionUpdate) });
      await untilSessionSummary(rt, sessionId, 'both tool calls are listed', (s) => (s?.recentActions?.length ?? 0) >= 2);

      const listed = summary();
      expect(listed?.recentActions).toEqual(['Bash', 'Search']);
      expect(typeof listed?.lastActionAt).toBe('number');
      expect(listed!.lastActionAt!).toBeGreaterThanOrEqual(before);
      expect(listed!.lastActionAt!).toBeLessThanOrEqual(Date.now());
      const stamped = listed!.lastActionAt;

      // An update of a call already listed is not a new action: same list, same stamp.
      await client.sessionEvent({ sessionId: providerSessionId, event: decodeSessionUpdate({
        sessionUpdate: 'tool_call_update', toolCallId: 'run-1', status: 'completed',
      } as SessionUpdate) });
      // The sync that publishes the completed row (status 'done') also rebuilds the summary (same `syncRecord` pass).
      await vi.waitFor(() => expect(toolStatus(live.states.activeTurn.snapshot().data, 'run-1')).toBe('done'));
      expect(summary()?.recentActions).toEqual(['Bash', 'Search']);
      expect(summary()?.lastActionAt).toBe(stamped);
    } finally {
      finish({ stopReason: 'end_turn' });
      await prompt;
      await rt.dispose();
    }
  });
});
