import type { LiveSettingsCapability } from '@gugu/session-core/agents/plugins';
import { noopLogger } from '@gugu/session-shared/logger';
import { describe, expect, it, vi } from 'vitest';
import { createRequestActivity, type PromptInput } from '@gugu/session-core/acp';
import { FakeAcpAgent } from '../acp-test-support';
import { SessionCell } from './cell';

// Pins the small module-level helpers of cell.ts that no other session-runtime test reaches through the cell:
// the turn trigger of a prompt, the tolerated session/close refusals, and the revert-point lookup timeout.

const stubMergeEnvelopes = (texts: readonly string[]): string =>
  `<gugu_deliveries count="${texts.length}">${texts.join('')}</gugu_deliveries>`;

const TEST_LIVE_SETTINGS: LiveSettingsCapability = {
  model: {
    channel: 'acp-config-option',
    ack: 'ack',
    busy: 'queue-next-turn',
    reloadRequired: false,
    recovery: 'none',
  },
  permission: {
    channel: 'acp-config-option',
    ack: 'ack',
    busy: 'queue-next-turn',
    reloadRequired: false,
    recovery: 'none',
  },
  effort: {
    channel: 'acp-config-option',
    ack: 'ack',
    busy: 'queue-next-turn',
    reloadRequired: false,
    recovery: 'none',
  },
};

function makeCell(agent = new FakeAcpAgent(), extra: Record<string, unknown> = {}) {
  const boundary = createRequestActivity(new Proxy(agent, { get(target, key) { const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } }) as never, ({ event }) => cell.push(event), { interruptAtToolBoundary: extra.midTurnSteer === 'interrupt-at-tool-boundary' });
  const cell = new SessionCell({
    mergeEnvelopes: stubMergeEnvelopes,
    sessionId: 'conv-1',
    projectId: 'proj-1',
    providerId: 'claude',
    acpSessionId: 'session-1',
    agent: boundary.agent,
    liveSettings: TEST_LIVE_SETTINGS,
    resolveAttachment: vi.fn().mockResolvedValue({ data: '', mimeType: 'image/png' }),
    logger: noopLogger,
    ...extra,
  });
  const push = cell.push.bind(cell);
  cell.push = (event, submitted) => { boundary.observe('session-1', event); push(event, submitted); };
  cell.applySessionReady();
  return { cell, agent };
}

async function triggerOf(input: { text: string; origin?: PromptInput['origin'] }) {
  const { cell, agent } = makeCell();
  agent.prompt = vi.fn().mockResolvedValue({ stopReason: 'end_turn' });
  try {
    expect((await cell.prompt(input)).success).toBe(true);
    await vi.waitFor(() => expect(cell.history().committed).toHaveLength(1));
    return cell.history().committed.at(-1)?.trigger;
  } finally { cell.dispose(); }
}

describe('SessionCell turn trigger (promptTrigger / isOwnerOrigin)', () => {
  it('a manual prompt opens an owner turn', async () => {
    expect(await triggerOf({ text: 'typed by the owner', origin: 'manual' })).toEqual({ kind: 'owner' });
  });

  it('a typed or origin-less prompt opens a delivery turn without chat ids, even when it carries an envelope', async () => {
    expect(await triggerOf({ text: 'opening delegation', origin: 'typed' })).toEqual({ kind: 'delivery' });
    expect(await triggerOf({ text: 'direct send' })).toEqual({ kind: 'delivery' });
    expect(await triggerOf({ text: '<gugu_delivery chat="x" route="chat">hi</gugu_delivery>', origin: 'typed' }))
      .toEqual({ kind: 'delivery' });
  });

  it('a communication prompt names each chat of its envelope heads once, in order', async () => {
    const text = '<gugu_delivery chat="a" route="chat">one</gugu_delivery>'
      + '<gugu_delivery chat="a" route="chat">two</gugu_delivery>'
      + '<gugu_delivery chat="b" route="chat">three</gugu_delivery>';
    expect(await triggerOf({ text, origin: 'communication' })).toEqual({ kind: 'delivery', chatIds: ['a', 'b'] });
  });

  it('a communication prompt without envelope heads or chats is a delivery without chat ids', async () => {
    expect(await triggerOf({ text: 'no envelope at all', origin: 'communication' })).toEqual({ kind: 'delivery' });
    expect(await triggerOf({ text: '<gugu_delivery from="a"/>', origin: 'communication' })).toEqual({ kind: 'delivery' });
  });

  it('a communication prompt whose heads are all scheduled opens a schedule turn; one unscheduled head makes it a delivery', async () => {
    const scheduled = '<gugu_delivery route="scheduled" chat="s">tick</gugu_delivery>'
      + '<gugu_delivery route="scheduled">tock</gugu_delivery>';
    expect(await triggerOf({ text: scheduled, origin: 'communication' })).toEqual({ kind: 'schedule' });
    const mixed = '<gugu_delivery route="scheduled" chat="s">tick</gugu_delivery>'
      + '<gugu_delivery route="chat" chat="c">hi</gugu_delivery>';
    expect(await triggerOf({ text: mixed, origin: 'communication' })).toEqual({ kind: 'delivery', chatIds: ['s', 'c'] });
  });
});

describe('SessionCell.closeSession refusals (isUnsupportedSessionClose)', () => {
  it.each([
    ['a JSON-RPC method-not-found code', { code: -32601 }],
    ['a method-not-found message naming session/close', { message: 'Method not found: session/close' }],
    ['an Error whose message names an unsupported session/close', new Error('"Method not found": session/close')],
  ])('treats %s as an unsupported close and resolves', async (_name, refusal) => {
    const { cell, agent } = makeCell();
    try {
      agent.closeSession.mockRejectedValueOnce(refusal);
      await expect(cell.closeSession()).resolves.toBeUndefined();
      expect(agent.closeSession).toHaveBeenCalledWith({ sessionId: 'session-1' });
    } finally { cell.dispose(); }
  });

  it.each([
    ['any other provider error', { code: -32603, message: 'boom' }],
    ['a method-not-found message naming another method', { message: 'Method not found: session/prompt' }],
  ])('rethrows %s unchanged', async (_name, refusal) => {
    const { cell, agent } = makeCell();
    try {
      agent.closeSession.mockRejectedValueOnce(refusal);
      await expect(cell.closeSession()).rejects.toBe(refusal);
    } finally { cell.dispose(); }
  });
});

describe('SessionCell revert point lookup timeout (withTimeout / REVERT_POINT_TIMEOUT_MS)', () => {
  it('waits 5 s for a point lookup that never answers, then settles the turn and warns with the timeout text', async () => {
    vi.useFakeTimers();
    try {
      const agent = new FakeAcpAgent();
      const warn = vi.fn();
      const revert = { point: vi.fn(() => new Promise<never>(() => {})), revert: vi.fn(async () => {}) };
      const { cell } = makeCell(agent, { revert, logger: { ...noopLogger, warn } });
      agent.prompt = vi.fn().mockResolvedValue({ stopReason: 'end_turn' });
      agent.extMethod = vi.fn();
      void cell.prompt({ text: 'hello' });
      await vi.advanceTimersByTimeAsync(4_950);
      expect(revert.point).toHaveBeenCalledTimes(1);
      expect(cell.history().committed).toHaveLength(0);
      expect(cell.sessionState.lifecycle).toBe('working');
      expect(warn).not.toHaveBeenCalledWith('SessionCell: revert point lookup failed', expect.anything());
      await vi.advanceTimersByTimeAsync(100);
      expect(cell.history().committed).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith('SessionCell: revert point lookup failed', expect.objectContaining({
        sessionId: 'conv-1',
        providerId: 'claude',
        error: expect.objectContaining({ name: 'Error', message: 'no answer in 5000 ms' }),
      }));
      cell.dispose();
    } finally { vi.useRealTimers(); }
  });
});
