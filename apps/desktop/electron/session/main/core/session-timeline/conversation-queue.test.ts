import { beforeEach, describe, expect, it, vi } from 'vitest';
const originalTurn = vi.hoisted(() => Symbol());
const mocks = vi.hoisted(() => ({ read: vi.fn(), life: { busyTurn: () => originalTurn, read: vi.fn(), reviseQueued: vi.fn(), discardRow: vi.fn(), takesMidReply: vi.fn(), insertWaitsBehindTurn: vi.fn(), beginInsertCancellation: vi.fn() }, client: { editQueuedPrompt: vi.fn(), deleteQueuedPrompt: vi.fn(), changeQueuePromptOrder: vi.fn(), steerQueuedPrompt: vi.fn(), cancelTurn: vi.fn() } }));
vi.mock('@main/core/acp/session-summary-reader', () => ({ readAcpSessionState: mocks.read }));
vi.mock('@main/core/acp/runtime-process/host', () => ({ getAcpRuntimeClient: async () => mocks.client }));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => mocks.life }));
import { changeConversationQueue, sendNowEndingTurn } from './conversation-queue';

const prompt = (id: string, origin = 'manual') => ({ id, text: id, origin, hiddenContext: 'retained context', attachments: [], createdAt: 1, updatedAt: 1 });
beforeEach(() => {
  vi.clearAllMocks();
  for (const method of Object.values(mocks.client)) method.mockResolvedValue({ success: true });
  mocks.read.mockResolvedValue({ isGenerating: true, activeTurnId: 't1', queuedPrompts: [prompt('a'), prompt('hidden', 'communication'), prompt('b')] });
  mocks.life.read.mockReturnValue({ pending: { items: [] } });
  mocks.life.reviseQueued.mockReturnValue(true);
  mocks.life.takesMidReply.mockReturnValue(true);
  mocks.life.insertWaitsBehindTurn.mockReturnValue(false);
  mocks.life.beginInsertCancellation.mockReset().mockImplementation((_, __, ___, retry) => retry ? undefined : () => {});
});

it('edits the runtime entry while retaining its context, attachments and edit reservation', async () => {
  const queueEdit = { draftText: 'editing', originalDraftText: 'unsent draft' };
  await changeConversationQueue('s', { kind: 'edit', id: 'a', text: 'new words', queueEdit });
  expect(mocks.client.editQueuedPrompt).toHaveBeenCalledWith({ sessionId: 's', id: 'a', input: {
    text: 'new words', hiddenContext: 'retained context', attachments: [], origin: 'manual',
  }, queueEdit });
});

it('reorders the visible queue without moving hidden communication slots', async () => {
  await changeConversationQueue('s', { kind: 'reorder', ids: ['b', 'a'] });
  expect(mocks.client.changeQueuePromptOrder).toHaveBeenCalledWith({ sessionId: 's', ids: ['b', 'hidden', 'a'] });
});

it('steers through the existing runtime operation without cancelling the current turn', async () => {
  await changeConversationQueue('s', { kind: 'send-now', id: 'b' });
  expect(mocks.client.steerQueuedPrompt).toHaveBeenCalledWith({ sessionId: 's', id: 'b' });
  expect(mocks.client.cancelTurn).not.toHaveBeenCalled();
});

it('moves the prompt first and then cancels the running turn on an agent that takes nothing mid-reply', async () => {
  mocks.life.takesMidReply.mockReturnValue(false);
  await changeConversationQueue('s', { kind: 'send-now', id: 'b' });
  expect(mocks.client.changeQueuePromptOrder).toHaveBeenCalledWith({ sessionId: 's', ids: ['b', 'a', 'hidden'] });
  expect(mocks.client.cancelTurn).toHaveBeenCalledWith({ sessionId: 's', turnId: 't1', forMessage: true });
});

it('refuses stale, duplicate, hidden and malformed writes', async () => {
  await expect(changeConversationQueue('s', { kind: 'reorder', ids: ['a', 'a'] })).rejects.toThrow('queue changed');
  await expect(changeConversationQueue('s', { kind: 'delete', id: 'hidden' })).rejects.toThrow('no longer available');
  await expect(changeConversationQueue('s', { kind: 'delete', id: 'gone' })).rejects.toThrow('no longer available');
  await expect(changeConversationQueue('s', { kind: 'unknown', id: 'a' } as never)).rejects.toThrow('Unsupported');
  expect(mocks.client.deleteQueuedPrompt).not.toHaveBeenCalled();
});

it.each(['/compact', ' /clear', '/compact keep the plan'])('no waiting message becomes a command by an edit: %s', async text => {
  mocks.life.read.mockReturnValue({ pending: { items: [{ messageId: 'h1', text: 'h1', state: 'queued', waits: true }] } });
  for (const id of ['h1', 'a']) await expect(changeConversationQueue('s', { kind: 'edit', id, text })).rejects.toThrow('queued_message_not_a_command');
  expect(mocks.life.reviseQueued).not.toHaveBeenCalled();
  expect(mocks.client.editQueuedPrompt).not.toHaveBeenCalled();
});

it('propagates a runtime refusal instead of reporting a successful edit', async () => {
  mocks.client.deleteQueuedPrompt.mockResolvedValue({ success: false, error: 'runtime refused' });
  await expect(changeConversationQueue('s', { kind: 'delete', id: 'a' })).rejects.toThrow('runtime refused');
});

describe('messages waiting in the host queue', () => {
  const waiting = (id: string) => ({ messageId: id, text: id, state: 'queued', waits: true });
  beforeEach(() => mocks.life.read.mockReturnValue({ pending: { items: [waiting('h1'), waiting('h2'), { ...waiting('gone'), state: 'accepted' }] } }));

  it('changes the host rows in place, never the runtime queue', async () => {
    await changeConversationQueue('s', { kind: 'reorder', ids: ['h2', 'h1'] });
    expect(mocks.life.reviseQueued).toHaveBeenLastCalledWith('s', { kind: 'order', messageIds: ['h2', 'h1'] });
    await changeConversationQueue('s', { kind: 'edit', id: 'h1', text: 'new words' });
    expect(mocks.life.reviseQueued).toHaveBeenLastCalledWith('s', { kind: 'text', messageId: 'h1', text: 'new words', queueEdit: null });
    await changeConversationQueue('s', { kind: 'delete', id: 'h2' });
    expect(mocks.life.discardRow).toHaveBeenCalledWith('s', 'h2');
    expect(mocks.client.changeQueuePromptOrder).not.toHaveBeenCalled();
    expect(mocks.client.editQueuedPrompt).not.toHaveBeenCalled();
    expect(mocks.client.deleteQueuedPrompt).not.toHaveBeenCalled();
  });

  it('send now inserts it; on an agent that takes nothing mid-reply the running turn ends so it goes next', async () => {
    await changeConversationQueue('s', { kind: 'send-now', id: 'h2' });
    expect(mocks.life.reviseQueued).toHaveBeenLastCalledWith('s', { kind: 'insert', messageId: 'h2' });
    expect(mocks.client.cancelTurn).not.toHaveBeenCalled();
    // It still waits behind the running turn: that turn is stopped for it.
    mocks.life.insertWaitsBehindTurn.mockReturnValue(true);
    await changeConversationQueue('s', { kind: 'send-now', id: 'h1' });
    expect(mocks.life.insertWaitsBehindTurn).toHaveBeenLastCalledWith('s', 'h1');
    expect(mocks.client.cancelTurn).toHaveBeenCalledWith({ sessionId: 's', turnId: 't1', forMessage: true });
  });

  it('does not insert the same host row twice while it is still waiting for delivery', async () => {
    mocks.life.reviseQueued.mockImplementationOnce(() => {
      mocks.life.read.mockReturnValue({ pending: { items: [{ ...waiting('h1'), inserted: true }, waiting('h2')] } });
      return true;
    });
    const action = { kind: 'send-now', id: 'h1' } as const;
    await Promise.all([changeConversationQueue('s', action), changeConversationQueue('s', action)]);
    expect(mocks.life.reviseQueued).toHaveBeenCalledExactlyOnceWith('s', { kind: 'insert', messageId: 'h1' });
  });

  it.each([
    { type: 'invalid_state', message: 'cancel refused' },
    { type: 'cancel_failed', message: 'cancel refused', cause: { code: -32602 } },
  ])('retries cancellation of the original active turn after $type without reinserting', async error => {
    const row = { ...waiting('h1'), inserted: true };
    const action = { kind: 'send-now', id: 'h1' } as const;
    let retry: string | undefined;
    mocks.life.reviseQueued.mockImplementationOnce(() => {
      mocks.life.read.mockReturnValue({ pending: { items: [row] } });
      return true;
    });
    mocks.life.insertWaitsBehindTurn.mockReturnValue(true);
    mocks.life.beginInsertCancellation.mockImplementation((_session, _id, turn, existing) => {
      if (existing && retry !== turn) return;
      retry = undefined;
      return (confirmed: boolean) => {
        if (!confirmed) return;
        retry = turn;
        mocks.life.read.mockReturnValue({ pending: { items: [{ ...row, insertCancellationRetry: true }] } });
      };
    });
    mocks.client.cancelTurn.mockResolvedValueOnce({ success: false, error });
    await expect(changeConversationQueue('s', action)).rejects.toThrow('cancel refused');
    expect(retry).toBe('t1');
    await Promise.all([changeConversationQueue('s', action), changeConversationQueue('s', action)]);
    expect(mocks.life.reviseQueued).toHaveBeenCalledTimes(1);
    expect(mocks.client.cancelTurn.mock.calls).toEqual([[{ sessionId: 's', turnId: 't1', forMessage: true }], [{ sessionId: 's', turnId: 't1', forMessage: true }]]);
  });

  it.each(['transport', 'wrapped-timeout', 'provider-internal', 'turn-ended', 'new-turn', 'dispatched'] as const)(
    'does not offer or make a cancel retry when %s', async outcome => {
      const action = { kind: 'send-now', id: 'h1' } as const;
      const complete = vi.fn();
      const pending = () => ({ pending: { items: [{ ...waiting('h1'), inserted: true }] } });
      mocks.life.reviseQueued.mockImplementationOnce(() => { mocks.life.read.mockImplementation(pending); return true; });
      mocks.life.insertWaitsBehindTurn.mockReturnValue(true);
      mocks.life.beginInsertCancellation.mockImplementation((_, __, ___, retry) => retry ? undefined : complete);
      mocks.client.cancelTurn.mockImplementationOnce(async () => {
        if (outcome === 'transport') throw new Error('request timed out');
        if (outcome === 'wrapped-timeout') return { success: false, error: { type: 'cancel_failed', cause: { code: 'ETIMEDOUT' } } };
        if (outcome === 'provider-internal') return { success: false, error: { type: 'cancel_failed', cause: { code: -32603 } } };
        if (outcome === 'turn-ended') mocks.read.mockResolvedValue({ isGenerating: false, activeTurnId: null, queuedPrompts: [] });
        if (outcome === 'new-turn') mocks.read.mockResolvedValue({ isGenerating: true, activeTurnId: 't2', queuedPrompts: [] });
        if (outcome === 'dispatched') {
          mocks.life.read.mockReturnValue({ pending: { items: [{ ...waiting('h1'), inserted: true, state: 'dispatching' }] } });
          mocks.life.insertWaitsBehindTurn.mockReturnValue(false);
        }
        return { success: false, error: { type: 'invalid_state', message: 'cancel refused' } };
      });
      await expect(changeConversationQueue('s', action)).rejects.toThrow();
      expect(complete).toHaveBeenCalledExactlyOnceWith(outcome === 'dispatched');
      // The real SessionLife finish also checks queued custody, covered by its SQLite-backed test.
      await changeConversationQueue('s', action).catch(() => {});
      expect(mocks.client.cancelTurn).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', turnId: 't1', forMessage: true });
    });

  it('a turn that ended while the message was being inserted is not stopped: the turn the message opened goes on', async () => {
    mocks.read.mockResolvedValue({ isGenerating: true, queuedPrompts: [] });
    await changeConversationQueue('s', { kind: 'send-now', id: 'h1' });
    expect(mocks.client.cancelTurn).not.toHaveBeenCalled();
  });

  it('the turn stopped is the one running before the row moved, never one the row opened', async () => {
    mocks.life.insertWaitsBehindTurn.mockReturnValue(true);
    // The row goes as it moves; the runtime then reports the turn it opened.
    mocks.life.reviseQueued.mockImplementation(() => { mocks.read.mockResolvedValue({ isGenerating: true, activeTurnId: 't2', queuedPrompts: [] }); return true; });
    await changeConversationQueue('s', { kind: 'send-now', id: 'h1' });
    expect(mocks.client.cancelTurn).toHaveBeenCalledWith({ sessionId: 's', turnId: 't1', forMessage: true });
  });

  it('refuses a message that already went, and an order mixing host rows with runtime entries', async () => {
    mocks.life.reviseQueued.mockReturnValueOnce(false);
    await expect(changeConversationQueue('s', { kind: 'send-now', id: 'h1' })).rejects.toThrow('already went');
    await expect(changeConversationQueue('s', { kind: 'reorder', ids: ['h1', 'a'] })).rejects.toThrow('queue changed');
  });
});

it("a denial's note goes first and ends a working turn; on an idle agent nothing is stopped", async () => {
  mocks.life.read.mockReturnValue({ pending: { items: [{ messageId: 'n1', state: 'queued' }] } });
  await sendNowEndingTurn('s', 'n1', originalTurn);
  expect(mocks.life.reviseQueued).not.toHaveBeenCalled();
  expect(mocks.client.cancelTurn).toHaveBeenCalledWith({ sessionId: 's', turnId: 't1', forMessage: true });
  vi.clearAllMocks();
  await sendNowEndingTurn('s', 'already-gone', originalTurn);
  expect(mocks.client.cancelTurn).not.toHaveBeenCalled();
  mocks.read.mockResolvedValue({ isGenerating: false, queuedPrompts: [] });
  await sendNowEndingTurn('s', 'n1', originalTurn);
  expect(mocks.client.cancelTurn).not.toHaveBeenCalled();
});

// Spec agent-dm-rendering §二 (#224): what the person's stop held waits in the pending area like any waiting message.
describe('messages the person\'s stop held', () => {
  // The host marks the rows the stop holds (`held`): the person's own; a delivery never is.
  const held = (id: string, own = true) => ({ messageId: id, text: id, state: 'queued', discardable: own, ...(own ? { held: true } : {}) });
  beforeEach(() => mocks.life.read.mockReturnValue({ hold: 'user-stop', pending: { items: [held('mine'), held('delivery', false)] } }));

  it('are the host\'s waiting rows: send now inserts it (the host lets the stop go for it), edit and delete change it in place', async () => {
    await changeConversationQueue('s', { kind: 'send-now', id: 'mine' });
    expect(mocks.life.reviseQueued).toHaveBeenLastCalledWith('s', { kind: 'insert', messageId: 'mine' });
    await changeConversationQueue('s', { kind: 'edit', id: 'mine', text: 'new words' });
    expect(mocks.life.reviseQueued).toHaveBeenLastCalledWith('s', { kind: 'text', messageId: 'mine', text: 'new words', queueEdit: null });
    await changeConversationQueue('s', { kind: 'delete', id: 'mine' });
    expect(mocks.life.discardRow).toHaveBeenCalledWith('s', 'mine');
    expect(mocks.client.deleteQueuedPrompt).not.toHaveBeenCalled();
  });

  it('a held delivery is not the person\'s: it is not in their queue', async () => {
    await expect(changeConversationQueue('s', { kind: 'delete', id: 'delivery' })).rejects.toThrow();
    expect(mocks.life.discardRow).not.toHaveBeenCalled();
  });
});
