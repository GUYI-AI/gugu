// @vitest-environment jsdom
import { setImmediate as drainPromises } from 'node:timers/promises';
import { createEffect, createRoot } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { connectDeliveredMessagePresentation } from '@renderer/lib/chat/delivered-message-presentation';
import { createChatContext, createChatState, createChatView, type TranscriptTurn } from './index';
import { messageFromItem } from './components/rows/message/message.def';
import { presentedMessage } from './state/delivery-presentation';
import { flattenTier, projectTier } from './state/flatten';
import { prepareTierTurns } from './state/flatten-tier-parts';
import type { SegmentCtx } from './core/units';

vi.mock('./state/flatten', async load => {
  const actual = await load<typeof import('./state/flatten')>();
  return { ...actual, flattenTier: vi.fn(actual.flattenTier), projectTier: vi.fn(actual.projectTier) };
});
vi.mock('./state/flatten-tier-parts', async load => {
  const actual = await load<typeof import('./state/flatten-tier-parts')>();
  return { ...actual, prepareTierTurns: vi.fn(actual.prepareTierTurns) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function idOf(index: number) {
  return '11111111-2222-4333-8444-' + String(index + 1).padStart(12, '0');
}

function deliveryText(id: string) {
  return renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: 'msg:' + id,
    at: '', chat: 'chat', chatKind: 'dm', content: 'Preview\n[Folder file gugu-file://proof — instructions]' });
}

function original(id: string): MessageItem {
  return { id, content_type: 'attachment', retracted_at: null, file_item_id: 'proof',
    content: '[附件] original.png (image/png)\n[Size] 1\n[Kind] image\n[Caption]\nOriginal caption' } as MessageItem;
}

function transcript(length: number, deliveries: number): TranscriptTurn[] {
  return Array.from({ length }, (_, index) => ({
    id: 'turn-' + index, seq: index + 1, initiator: 'user', outcome: { kind: 'done' }, items: [
      { kind: 'message', role: 'user', id: 'input-' + index, seq: 1, text: index < deliveries ? deliveryText(idOf(index)) : 'plain ' + index },
      { kind: 'message', role: 'assistant', id: 'reply-' + index, seq: 2, text: 'reply ' + index },
    ],
  }));
}

function stubView() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('requestIdleCallback', () => 1);
  vi.stubGlobal('cancelIdleCallback', () => {});
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [], ready: Promise.resolve() } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    { font: '', measureText: (text: string) => ({ width: text.length * 7 }) } as unknown as RenderingContext);
  return () => {
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(performance.now());
  };
}

it('publishes readbacks by frame and updates only matching rows of a settled transcript', async () => {
  const runFrame = stubView();
  const turns = transcript(64, 8);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  state.transcript.history.seed(turns);
  const host = document.body.appendChild(document.createElement('div'));
  const view = createChatView({ context, state, parent: host, commands: {} });
  const captions: string[][] = [[], []];
  const disposeRows = createRoot(dispose => {
    for (const [index, changes] of captions.entries()) {
      const input = turns[index].items[0];
      if (input.kind !== 'message') throw new Error('expected delivered input');
      const row = messageFromItem(input, { deliveredMessage: state.session.state.deliveredMessage } as SegmentCtx);
      createEffect(() => { changes.push(presentedMessage(row).text); });
    }
    return dispose;
  });
  const publish = vi.spyOn(state.session, 'publishDeliveredMessages');
  const last = Promise.withResolvers<MessageItem>();
  const load = vi.fn(async (id: string) => id === idOf(1) ? last.promise : original(id));
  const onError = vi.fn();
  let stop: (() => void) | undefined;
  try {
    expect(vi.mocked(projectTier).mock.calls.some(([groups, ctx, , , , , pass]) => groups.length === turns.length && !ctx.active && pass)).toBe(true);
    vi.mocked(projectTier).mockClear();
    vi.mocked(flattenTier).mockClear();
    vi.mocked(prepareTierTurns).mockClear();
    stop = connectDeliveredMessagePresentation(state, load, onError);
    await drainPromises();
    expect(load).toHaveBeenCalledTimes(8);
    expect(publish).not.toHaveBeenCalled();
    runFrame();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(captions).toEqual([['Preview', 'Original caption'], ['Preview']]);
    // A subsequent read in a hidden, retained view must update only the newly resolved row.
    view.setShown(false);
    last.resolve(original(idOf(1)));
    await drainPromises();
    runFrame();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(captions).toEqual([['Preview', 'Original caption'], ['Preview', 'Original caption']]);
    for (let i = 0; i < 8; i++) expect(state.session.state.deliveredMessage(idOf(i))?.attachments?.[0].name).toBe('original.png');
    expect(projectTier).not.toHaveBeenCalled();
    expect(vi.mocked(flattenTier).mock.calls.filter(([items]) => items.length === turns.length)).toHaveLength(0);
    expect(vi.mocked(prepareTierTurns).mock.calls.filter(([items]) => items.length === turns.length)).toHaveLength(0);
    // Appending a genuine new input can segment that input. Its later readback must not revisit history.
    const appended = transcript(1, 0)[0];
    const addedId = idOf(8);
    const nextSource = Promise.withResolvers<MessageItem>();
    load.mockImplementationOnce(async () => nextSource.promise);
    state.transcript.history.append([{ ...appended, id: 'late-turn', seq: 65, items: [
      { kind: 'message', role: 'user', id: 'late-input', seq: 1, text: deliveryText(addedId) },
    ] }]);
    await drainPromises();
    expect(load).toHaveBeenCalledTimes(9);
    vi.mocked(projectTier).mockClear();
    vi.mocked(flattenTier).mockClear();
    vi.mocked(prepareTierTurns).mockClear();
    nextSource.resolve(original(addedId));
    await drainPromises();
    runFrame();
    expect(state.session.state.deliveredMessage(addedId)?.text).toBe('Original caption');
    expect(publish).toHaveBeenCalledTimes(3);
    expect(projectTier).not.toHaveBeenCalled();
    expect(flattenTier).not.toHaveBeenCalled();
    expect(prepareTierTurns).not.toHaveBeenCalled();
    expect(captions).toEqual([['Preview', 'Original caption'], ['Preview', 'Original caption']]);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    stop?.(); disposeRows(); view.dispose(); host.remove(); state.dispose(); context.dispose();
  }
});
it('settles unavailable, unsuitable, failed and stalled reads once and keeps draining the transcript', async () => {
  const runFrame = stubView();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const summary = vi.spyOn(console, 'info').mockImplementation(() => {});
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  const errors = vi.fn();
  const signals = new Map<string, AbortSignal>();
  const load = vi.fn(async (id: string, signal: AbortSignal): Promise<MessageItem | null> => {
    signals.set(id, signal);
    if (id === idOf(0)) return null;
    if (id === idOf(1)) return original(idOf(0));
    if (id === idOf(2)) return { ...original(id), retracted_at: '2026-01-01T00:00:00Z' };
    if (id === idOf(3)) throw new Error('read failed');
    if (id === idOf(4)) return new Promise(() => {});
    return original(id);
  });
  const stop = connectDeliveredMessagePresentation(state, load, errors);
  try {
    const turns = transcript(8, 8);
    state.transcript.history.seed(turns);
    await drainPromises();
    expect(load).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(signals.get(idOf(4))?.aborted).toBe(true);
    expect(errors.mock.calls.map(([id]) => id)).toEqual([idOf(3), idOf(4)]);
    expect(summary).toHaveBeenCalledWith(expect.any(String), {
      phase: 'settled', requested: 8, queued: 0, inFlight: 0, cached: 0, resolved: 3,
      unavailable: 1, mismatched: 1, unpresentable: 1, timedOut: 1, failed: 1,
    });
    stop(); // The three successes have settled but their frame has not run.
    const afterRemount = vi.fn(async (id: string) => original(id));
    const detach = connectDeliveredMessagePresentation(state, afterRemount, errors);
    try {
      state.transcript.history.seed([...turns]);
      await drainPromises();
      runFrame();
      expect(afterRemount).not.toHaveBeenCalled();
      expect(state.session.state.deliveredMessage(idOf(7))?.text).toBe('Original caption');
    } finally { detach(); }
  } finally {
    stop(); state.dispose(); context.dispose(); vi.useRealTimers();
  }
});
it('shares one in-flight read across hosts and retries only an interrupted read on remount', async () => {
  const runFrame = stubView();
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  state.transcript.history.seed(transcript(1, 1));
  const pending = Promise.withResolvers<MessageItem>();
  const first = vi.fn((_id: string, _signal: AbortSignal) => pending.promise);
  const second = vi.fn(async (id: string) => original(id));
  const errors = vi.fn();
  const left = connectDeliveredMessagePresentation(state, first, errors);
  const right = connectDeliveredMessagePresentation(state, second, errors);
  let later: (() => void) | undefined;
  try {
    await drainPromises();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    const signal = first.mock.calls[0]![1];
    left();
    expect(signal.aborted).toBe(false);
    right();
    expect(signal.aborted).toBe(true);
    later = connectDeliveredMessagePresentation(state, second, errors);
    pending.resolve({ ...original(idOf(0)), content: 'obsolete' });
    await drainPromises();
    runFrame();
    expect(second).toHaveBeenCalledTimes(1);
    expect(state.session.state.deliveredMessage(idOf(0))?.text).toBe('Original caption');
    expect(errors).not.toHaveBeenCalled();
  } finally {
    left(); right(); later?.(); state.dispose(); context.dispose();
  }
});
