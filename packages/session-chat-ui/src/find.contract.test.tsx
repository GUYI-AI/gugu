/** @jsxImportSource solid-js */
import { describe, expect, it } from 'vitest';
import { locateFindRange } from './find-highlight';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView, type ChatView } from '@session-chat/chat-view';
import type { ChatMessage, TranscriptTurn } from '@session-chat/model';
import { createChatState } from '@session-chat/state/chat-state';
import { until, untilStable } from '../../../tests/support/awaitCondition';

const NEEDLE = 'needle-4417';

const msg = (id: string, role: ChatMessage['role'], text: string): ChatMessage => ({ kind: 'message', id, seq: 0, role, text });
const exec = (id: string, command: string, outputText: string) => ({
  kind: 'execute-tool-call' as const,
  id,
  seq: 0,
  toolCallId: id,
  title: command,
  command,
  outputText,
  status: 'done' as const,
  parentToolCallId: null,
});
const turn = (id: string, items: unknown[]): TranscriptTurn => ({
  id,
  seq: 0,
  initiator: 'user',
  items: items as TranscriptTurn['items'],
  outcome: { kind: 'done' },
});

/** 40 output lines, the match on line 30: outside the expanded output window. */
const OUTPUT = Array.from({ length: 40 }, (_, i) => (i === 29 ? `FAIL ${NEEDLE.toUpperCase()}` : `ok line ${i + 1}`)).join('\n');
/** The first command's output is folded even when the tool rows themselves are visible. */
const FOLDED = turn('t0', [
  msg('u0', 'user', 'Please run the suite'),
  exec('e1', 'make test', OUTPUT),
  exec('e2', 'ls', 'a\nb'),
  msg('a0', 'assistant', 'The suite ran.'),
]);
/** Enough turns to push the first one far outside the virtualized viewport. */
const FILLER = Array.from({ length: 60 }, (_, i) =>
  turn(`t${i + 1}`, [msg(`u${i + 1}`, 'user', `Question ${i + 1}`), msg(`a${i + 1}`, 'assistant', `Answer ${i + 1}.`)])
);
/** Long replies: reading all of them for a first query takes far longer than one slice. */
const paragraph = (i: number, k: number) => `Paragraph ${k} of reply ${i}, **bold** and \`code\` and a [link](https://example.com/${i}/${k}). `.repeat(6);
const LONG = Array.from({ length: 30 }, (_, i) =>
  turn(`tl${i}`, [
    msg(`ul${i}`, 'user', `Question ${i}`),
    msg(`al${i}`, 'assistant', Array.from({ length: 40 }, (_, k) => paragraph(i, k)).join('\n\n') + (i === 0 ? ` Closing ${NEEDLE}.` : '')),
  ])
);

type Highlights = { get(name: string): { size: number; values(): IterableIterator<Range> } | undefined };
const highlighted = (): Range | null => {
  const h = (globalThis as unknown as { CSS: { highlights: Highlights } }).CSS.highlights.get('gugu-chat-find');
  return h && h.size > 0 ? (h.values().next().value ?? null) : null;
};
const highlightedRow = () =>
  highlighted()?.startContainer.parentElement?.closest<HTMLElement>('[data-item-id]')?.dataset.itemId;

async function mount(turns: TranscriptTurn[]) {
  const ctx = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 72 } });
  const state = createChatState(ctx);
  state.transcript.history.seed(turns);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:800px;height:600px;';
  document.body.appendChild(host);
  const view: ChatView = createChatView({ context: ctx, state, parent: host, stickToBottom: true });
  const scroller = () => host.querySelector<HTMLElement>('[data-chat-scroll]') as HTMLElement;
  await until('rows mount', () => host.querySelector('[data-chat-canvas] [data-item-id]') != null);
  await untilStable('transcript settles', () => [scroller().scrollTop, scroller().scrollHeight]);
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-chat-canvas] [data-item-id="${id}"]`);
  const dispose = () => {
    view.dispose();
    host.remove();
  };
  return { view, state, scroller, row, dispose };
}

function expectInside(inner: DOMRect, outer: DOMRect, what: string) {
  expect(inner.top, `${what}: top`).toBeGreaterThanOrEqual(outer.top);
  expect(inner.bottom, `${what}: bottom`).toBeLessThanOrEqual(outer.bottom);
}

describe('ChatView find', () => {
  it.each([
    ['ΚΟΣΜΟΣ END', 'κοσμος', 'ΚΟΣΜΟΣ'],
    ['ΚΟΣΜΟΣ END', 'ΚΟΣΜΟΣ END', 'ΚΟΣΜΟΣ END'],
    ['Ιδού ΚΟΣΜΟ**Σ**!', 'ΚΟΣΜΟΣ', 'ΚΟΣΜΟΣ'],
    ['İpek **ABC**𐐀!', 'abc𐐨', 'ABC𐐀'],
  ])('highlights the original text in %s for %s', async (body, query, expected) => {
    const m = await mount([turn('case', [msg('u', 'user', 'Test'), msg('a', 'assistant', body)])]);
    try {
      expect(await m.view.find(query)).toEqual({ currentIndex: 1, total: 1 });
      const row = m.row('a');
      expect(row && locateFindRange(row, query, 0)?.toString()).toBe(expected);
      await until('the counted match is highlighted', () => highlighted() != null);
      expect(highlightedRow()).toBe('a');
      expect(highlighted()?.toString()).toBe(expected);
    } finally {
      m.dispose();
    }
  });

  it('opens the folds a match sits behind and scrolls it in from far outside the viewport', async () => {
    const m = await mount([FOLDED, ...FILLER]);
    try {
      // Before: the turn is not mounted and nothing is highlighted.
      expect(m.row('e1')).toBeNull();
      expect(highlighted()).toBeNull();

      expect(await m.view.find('NEEDLE-4417')).toEqual({ currentIndex: 1, total: 1 });
      await until('the match is highlighted', () => highlighted() != null);
      await untilStable('the jump settles', () => [m.scroller().scrollTop, highlighted()?.getBoundingClientRect().top]);

      const range = highlighted() as Range;
      const e1 = m.row('e1');
      expect(range.toString().toLowerCase()).toBe(NEEDLE);
      expect(e1?.querySelector('[data-collapse-id="e1"]')?.getAttribute('aria-expanded')).toBe('true');
      expect(e1?.contains(range.startContainer)).toBe(true);

      const hit = range.getBoundingClientRect();
      expect(hit.height).toBeGreaterThan(0);
      expectInside(hit, m.scroller().getBoundingClientRect(), 'inside the transcript viewport');
      // The expanded command output renders in its own scrollable window.
      const scrolls = (el: HTMLElement) =>
        el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY);
      let output: HTMLElement | null = range.startContainer.parentElement;
      while (output && output !== e1 && !scrolls(output)) output = output.parentElement;
      expect(output && output !== e1 ? output.scrollTop : 0, 'the output window scrolled').toBeGreaterThan(0);
      expectInside(hit, (output as HTMLElement).getBoundingClientRect(), 'inside the output window');
    } finally {
      m.dispose();
    }
  });

  it('finds a reply far off screen without keeping the blocks of the rows it reads', async () => {
    const story = `Once upon a time, **${NEEDLE}** woke up.`;
    const early = turn('tf', [msg('uf', 'user', 'Tell me a story'), msg('af', 'assistant', story)]);
    const m = await mount([early, ...FILLER]);
    const kept = (id: string, text: string) => m.state.parseCaches.readBlocks(id, text) === m.state.parseCaches.readBlocks(id, text);
    try {
      // The parse cache holds what was drawn: the latest reply, not the first one.
      expect(kept('a60', 'Answer 60.')).toBe(true);
      expect(kept('af', story)).toBe(false);

      expect(await m.view.find(NEEDLE)).toEqual({ currentIndex: 1, total: 1 });
      // Reading every row for the query kept none of them.
      expect(kept('a30', 'Answer 30.')).toBe(false);
      await until('the far reply is highlighted', highlightedRow, (id) => id === 'af');
      expect(highlighted()?.toString()).toBe(NEEDLE);
    } finally {
      m.dispose();
    }
  });

  it('starts at the viewport and steps through matches in transcript order, wrapping both ways', async () => {
    const first = turn('ta', [msg('ua', 'user', `Remember ${NEEDLE}`), msg('aa', 'assistant', 'Noted.')]);
    const last = turn('tz', [msg('uz', 'user', 'Last question'), msg('az', 'assistant', `Closing: ${NEEDLE} again.`)]);
    const m = await mount([first, ...FILLER, last]);
    try {
      // Parked at the bottom: the first match at or below the viewport is the last one.
      expect(await m.view.find(NEEDLE)).toEqual({ currentIndex: 2, total: 2 });
      await until('bottom match', highlightedRow, (id) => id === 'az');
      expect(await m.view.findStep('next')).toEqual({ currentIndex: 1, total: 2 });
      await until('wraps to the first match', highlightedRow, (id) => id === 'ua');
      expect(await m.view.findStep('prev')).toEqual({ currentIndex: 2, total: 2 });
      await until('wraps back to the last match', highlightedRow, (id) => id === 'az');
      m.view.clearFind();
      expect(highlighted()).toBeNull();
    } finally {
      m.dispose();
    }
  });
  it('keeps stepping honest on a row whose text carries astral characters', async () => {
    const row = turn('te', [msg('ue', 'user', `🎉🎉🎉🎉 ${NEEDLE} ${NEEDLE}`)]);
    const m = await mount([row]);
    try {
      await m.view.find(NEEDLE);
      await until('a match is highlighted', () => highlighted() != null);
      const before = (highlighted() as Range).startOffset;
      expect((await m.view.findStep('next'))?.total).toBe(2);
      await until('the highlight moves to the other match', () => ((highlighted() as Range | null)?.startOffset ?? before) !== before);
      expect((highlighted() as Range).toString().toLowerCase()).toBe(NEEDLE);
    } finally {
      m.dispose();
    }
  });

  it('reads a long conversation between tasks, so the page handles input while a first query runs', async () => {
    const m = await mount(LONG);
    try {
      const order: string[] = [];
      const searching = m.view.find(NEEDLE).then((status) => (order.push('found'), status));
      setTimeout(() => order.push('input'), 0);
      expect(await searching).toEqual({ currentIndex: 1, total: 1 });
      expect(order).toEqual(['input', 'found']);
      await until('the far reply is highlighted', highlightedRow, (id) => id === 'al0');
    } finally {
      m.dispose();
    }
  });

  it('drops a search that a close or a newer query took over', async () => {
    const m = await mount(LONG);
    try {
      const closed = m.view.find('paragraph 3 of reply 7');
      m.view.clearFind();
      expect(await closed).toBeNull();
      expect(highlighted()).toBeNull();

      const older = m.view.find('paragraph 3 of reply 7');
      const newer = m.view.find(NEEDLE);
      expect(await older).toBeNull();
      expect(await newer).toEqual({ currentIndex: 1, total: 1 });
      await until('the newer query is highlighted', highlightedRow, (id) => id === 'al0');
    } finally {
      m.dispose();
    }
  });
});
