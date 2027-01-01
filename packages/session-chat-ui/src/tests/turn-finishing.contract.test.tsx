/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import type { TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const teardown: (() => void)[] = [];
afterEach(() => { teardown.splice(0).forEach(dispose => dispose()); });

const say = (id: string, seq: number, role: 'user' | 'assistant', text: string) => ({ kind: 'message' as const, id, seq, role, text });
const shell = (id: string, seq: number) => ({ kind: 'execute-tool-call' as const, id, seq, toolCallId: id, toolName: 'Bash', title: id, command: `cat ${id}.txt`, status: 'done' as const });
const turn = (id: string, seq: number, ended = true): TranscriptTurn => ({ id, seq, initiator: 'user', startedAt: Date.now() - 60_000,
  ...(ended ? { endedAt: Date.now() - 30_000, outcome: { kind: 'done' as const } } : {}),
  items: [say(`${id}-ask`, 0, 'user', 'Check the build.'), shell(`${id}-a`, 1), shell(`${id}-b`, 2), say(`${id}-reply`, 3, 'assistant', 'All green.')] });

async function mount(composer: 'slot' | 'none' = 'none') {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 72, agentConversation: true } });
  const state = createChatState(context);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;inset:0;width:800px;height:900px';
  const view = createChatView({ context, state, parent: host, composer });
  teardown.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const layout = () => untilStable('rows settle', () => [...host.querySelectorAll<HTMLElement>('[data-index]')].map(row => [row.style.top, row.style.height]));
  return { host, state, view, layout };
}

describe('the page at the end of a reply', () => {
  it('keeps the room under the reply when the turn ends', async () => {
    const v = await mount();
    v.state.transcript.history.seed([turn('one', 0)]);
    v.state.transcript.activeTurn.set(turn('live', 1, false));
    const row = () => v.host.querySelector<HTMLElement>('[data-user-card="live-reply"]')?.closest<HTMLElement>('[data-index]') ?? null;
    await until('the reply mounts', () => !!row());
    await v.layout();
    // From the bubble's top to the row's end: the seam above it belongs to the process, which folds when the turn ends.
    const below = () => row()!.getBoundingClientRect().bottom - row()!.querySelector('[data-user-card]')!.getBoundingClientRect().top;
    const running = below();
    v.state.transcript.activeTurn.set(null);
    v.state.transcript.history.append([turn('live', 1)]);
    // The row takes its new height over several frames, and the room holds in each of them, from the first.
    const seen = [below()];
    await until('the reply gets its actions', () => !!row()?.querySelector('[data-user-message-actions]'));
    await untilStable('the reply comes to rest', () => { seen.push(below()); return row()!.getBoundingClientRect().height; });
    for (const room of seen) expect(room).toBeCloseTo(running, 0);
  });

  it('stands the composer on the message column, scrollbar or not', async () => {
    const v = await mount('slot');
    v.state.transcript.history.seed(Array.from({ length: 12 }, (_, i) => turn(`t${i}`, i)));
    await until('composer slot mounts', () => v.view.composerSlot !== null);
    const slot = v.view.composerSlot!;
    slot.append(Object.assign(document.createElement('div'), { style: 'height:80px' }));
    await v.layout();
    const scroller = v.host.querySelector<HTMLElement>('[data-chat-scroll]')!;
    const edges = (element: Element) => { const { left, right } = element.getBoundingClientRect(); return [left, right]; };
    const canvas = edges(v.host.querySelector('[data-chat-canvas]')!);
    for (const track of [0, 14]) {
      scroller.style.borderRight = `${track}px solid transparent`; // stands in for a scrollbar track of that width
      await untilStable('columns settle', () => [edges(v.host.querySelector('[data-chat-canvas]')!), edges(slot)]);
      const column = edges(v.host.querySelector('[data-chat-canvas]')!);
      expect(edges(slot)[0]).toBeCloseTo(column[0], 0);
      expect(edges(slot)[1]).toBeCloseTo(column[1], 0);
      if (track) expect(column).not.toEqual(canvas);
    }
  });
});
