/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptTurn } from '@session-chat/model';
import { until } from '../../../../tests/support/awaitCondition';

const dispose: (() => void)[] = [];
afterEach(() => dispose.splice(0).forEach(fn => fn()));

const frames = (n: number) => new Promise<void>(resolve => {
  const step = (left: number) => left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1));
  step(n);
});

function mount() {
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;width:800px;height:600px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host });
  dispose.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  state.transcript.history.seed(Array.from({ length: 30 }, (_, i) => ({
    id: `turn-${i}`, seq: i, initiator: 'user', outcome: { kind: 'done' }, items: [
      { kind: 'message', id: `q-${i}`, seq: 0, role: 'user', text: `Question ${i}` },
      { kind: 'message', id: `a-${i}`, seq: 1, role: 'assistant', text: `Answer ${i}\n\n`.repeat(4) },
    ],
  } as TranscriptTurn)));
  const scroller = () => host.querySelector<HTMLElement>('[data-chat-scroll]')!;
  const atBottom = () => { const el = scroller(); return el.scrollHeight - el.scrollTop - el.clientHeight < 2; };
  return { host, state, scroller, atBottom };
}

describe('a transcript the host moves to another box', () => {
  it('keeps its place when the host moves it as the app does, and keeps following', async () => {
    const { host, state, scroller, atBottom } = mount();
    await until('the transcript scrolls and sits at its end', () => scroller().scrollHeight > scroller().clientHeight * 2 && atBottom());
    await frames(3);
    expect(state.scroll.get()).toEqual({ kind: 'tail' });

    // The app moves a retained conversation between its boxes with moveBefore (placeIn): the scroller keeps its offset.
    const box = document.createElement('div');
    document.body.append(box);
    dispose.push(() => box.remove());
    const before = scroller().scrollTop;
    (box as HTMLElement & { moveBefore(node: Node, child: Node | null): void }).moveBefore(host, null);
    expect(scroller().scrollTop).toBe(before);
    state.transcript.activeTurn.set({ id: 'live', seq: 30, initiator: 'user', items: [
      { kind: 'message', id: 'q-live', seq: 0, role: 'user', text: 'One more question' },
    ] } as TranscriptTurn);

    await until('the transcript is at its new end', atBottom);
    await frames(3);
    expect(atBottom()).toBe(true);
    expect(state.scroll.get()).toEqual({ kind: 'tail' });
  });

  // Known fallback, not handled: a host taken out of the page and appended back (placeIn's path for a host that left the
  // document, which no conversation with a scroll position takes) comes back at 0. The frame after reads that 0 as the
  // browser's (@@@unannounced-scroll), unless the late announcement of a write of ours lands after the move and reads it:
  // then it is taken as the reader's and the conversation stays at its top.
  it('known fallback: appended back, the scroller is put back at 0', async () => {
    const { host, scroller, atBottom } = mount();
    await until('the transcript scrolls and sits at its end', () => scroller().scrollHeight > scroller().clientHeight * 2 && atBottom());
    await frames(3);
    const box = document.createElement('div');
    document.body.append(box);
    dispose.push(() => box.remove());
    box.append(host);
    expect(scroller().scrollTop).toBe(0);
  });

  it('still takes a scroll the browser announces as the reader leaving the end', async () => {
    const { state, scroller, atBottom } = mount();
    await until('the transcript scrolls and sits at its end', () => scroller().scrollHeight > scroller().clientHeight * 2 && atBottom());
    await frames(3);
    // The reader's scroll lands in a task, and the browser announces it before the next frame reads it.
    await new Promise<void>(resolve => setTimeout(() => { scroller().scrollTop = 0; resolve(); }, 0));
    await until('the reader position is recorded', () => state.scroll.get().kind === 'anchor');
  });
});
