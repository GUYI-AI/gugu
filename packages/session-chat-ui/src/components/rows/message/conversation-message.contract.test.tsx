/** @jsxImportSource solid-js */
import { codexReplyText } from '@gugu/core/shared/reasoningText.mjs';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import type { ChatCommands } from '@session-chat/commands';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { ThemeContext } from '@session-chat/components/contexts/ThemeContext';
import { CachesContext } from '@session-chat/components/contexts/CachesContext';
import { SelfIdentityProvider } from '@session-chat/lib/self-identity';
import { ConversationProcess } from './ConversationProcess';
import { ViewShownContext } from '@session-chat/view-visibility';
import { conversationBubbleKey } from './conversation-body';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import type { QuotedMessage } from '@session-chat/state/chat-state';
import { messageUnitDef, normalizeMessage } from './message.def';
import { cardFadeOverlay } from './user-message.css';

async function mount(raw: ChatMessage, width = 600, commands: ChatCommands = {}, sibling?: ChatMessage, extraCtx: Partial<MeasureCtx> = {}) {
  const item = normalizeMessage(raw);
  const [data, setData] = createSignal(item);
  const theme = extraCtx.theme ?? buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 72, agentConversation: true });
  const caches = createChatCaches();
  const ctx: MeasureCtx = { theme, caches, width, commands: { conversationAgentName: () => 'Codex 11', ...commands }, selfIdentity: { userId: 'owner', displayName: '刘威', guguNumber: 111179 }, isCollapsed: () => false, expanded: () => false, ...extraCtx };
  const renderCtx: RenderCtx = { measureCtx: () => ctx, viewState: { isCollapsed: () => false } };
  const host = document.createElement('div');
  host.style.width = `${width}px`;
  host.dataset.chatLayout = 'double';
  document.body.append(host);
  const Comp = messageUnitDef.Render;
  const dispose = render(() => <ThemeContext.Provider value={() => theme}><CachesContext.Provider value={caches}>
    <SelfIdentityProvider value={() => ({ userId: 'owner', displayName: '刘威', guguNumber: 111179 })}>
    <CommandsContext.Provider value={() => ({ conversationAgentName: () => 'Codex 11', ...commands })}>
        <Comp data={data()} ctx={renderCtx} vars={messageUnitDef.vars!} />
        {sibling && <Comp data={normalizeMessage(sibling)} ctx={renderCtx} vars={messageUnitDef.vars!} />}
    </CommandsContext.Provider></SelfIdentityProvider>
  </CachesContext.Provider></ThemeContext.Provider>, host);
  await document.fonts.ready;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return { host, item, ctx, update: (next: ChatMessage) => setData(normalizeMessage(next)), dispose: () => { dispose(); host.remove(); } };
}

const QUOTE_LINE = '[data-slot="conversation-quote-line"]';
const QUOTE_OPEN = '[data-slot="conversation-quote-open"]';
/** The line a reply's bubble opens with: once in the row, inside the bubble, 24px high, above every line of its words. */
function expectQuoteLineAtTop(row: HTMLElement, text: string): HTMLElement {
  const lines = row.querySelectorAll<HTMLElement>(QUOTE_LINE);
  expect(lines).toHaveLength(1);
  const line = lines[0]!, bubble = line.closest<HTMLElement>('[data-user-card]');
  expect(bubble, 'the quote line is inside the bubble').not.toBeNull();
  expect(line.textContent).toBe(text);
  const box = line.getBoundingClientRect(), card = bubble!.getBoundingClientRect();
  expect(box.height).toBe(24);
  expect(box.top - card.top).toBeLessThanOrEqual(16);
  const walker = document.createTreeWalker(bubble!.querySelector<HTMLElement>('[data-conversation-text]')!, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const range = document.createRange(); range.selectNodeContents(node);
    for (const rect of Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0)) {
      expect(rect.top, `${JSON.stringify(node.textContent)} sits below the quote line`).toBeGreaterThanOrEqual(box.bottom - 0.5);
    }
  }
  return line;
}

it('copies only projected Codex reply text', async () => {
  const writeClipboardText = vi.fn(async (_text: string) => {});
  const raw = 'Answer.<oai-mem-citation>synthetic</oai-mem-citation>';
  const view = await mount({ kind: 'message', id: 'reply', role: 'assistant', text: codexReplyText(raw) }, 600, { writeClipboardText });
  try {
    expect(view.host.textContent).toContain('Answer.');
    expect(view.host.outerHTML).not.toMatch(/synthetic|oai-mem-citation/);
    view.host.querySelector<HTMLButtonElement>('[data-slot="message-copy"]')!.click();
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('Answer.');
  } finally { view.dispose(); }
});

it('does not render the removed quote-to-composer footer action for a legacy host callback', async () => {
  const quote = vi.fn();
  const legacy = { onQuoteMessage: quote, conversationAgentName: () => 'Agent' };
  const view = await mount({ kind: 'message', id: 'no-composer-quote', sourceItemId: 'stable-source', role: 'assistant', text: 'A short reply', at: 1700000000000 }, 390, legacy);
  try {
    const footer = view.host.querySelector('[data-user-message-actions]')!;
    expect(footer.querySelectorAll('button')).toHaveLength(1);
    expect(footer.querySelector('[data-slot="message-copy"]')).not.toBeNull();
    expect(quote).not.toHaveBeenCalled();
  } finally { view.dispose(); }
});

it.each([188, 220, 390, 600])('keeps collapse, time and copy in one measured footer and the quote line at the bubble\'s top at %spx', async width => {
  const item: ChatMessage = { kind: 'message', id: 'expanded-density', sourceItemId: 'source-expanded', role: 'assistant',
    text: 'A long Markdown paragraph with **emphasis**.\n\n'.repeat(35), at: 1700000000000,
    conversationTail: true, conversationPreviousSpeaker: '$agent', sentReplyTo: 'older',
    conversationReply: { itemId: 'older', text: 'The earlier source', from: 'Peer' } };
  const legacyQuote = vi.fn();
  const commands = { onQuoteMessage: legacyQuote, onConversationReply: vi.fn() };
  const key = conversationBubbleKey(item);
  const view = await mount(item, width, commands, undefined, { expanded: id => id === key, latestConversationMessageId: 'later' });
  try {
    const footer = view.host.querySelector<HTMLElement>('[data-user-message-actions]')!;
    const controls = [footer.querySelector<HTMLElement>('[data-collapse-id]')!, footer.querySelector<HTMLElement>('time')!,
      footer.querySelector<HTMLElement>('[data-slot="message-copy"]')!];
    expect(controls.every(Boolean)).toBe(true);
    const centers = controls.map(element => { const b = element.getBoundingClientRect(); return b.top + b.height / 2; });
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    expect(footer.querySelectorAll('button')).toHaveLength(2);
    // The quoted message opens the bubble, as a chat bubble's quote line does; the footer carries none.
    expectQuoteLineAtTop(view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, 'Peer: The earlier source');
    expect(footer.querySelector(QUOTE_LINE)).toBeNull();
    expect(legacyQuote).not.toHaveBeenCalled();
    expect(footer.scrollWidth).toBeLessThanOrEqual(footer.clientWidth);
    expect(controls[0].getAttribute('data-collapse-id')).toBe(key);
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
  } finally { view.dispose(); }
});

it('keeps a long Markdown quote to one cut line in the standalone shared transcript', async () => {
  const text = '| Key | Value |\n| --- | --- |\n' + '| **Opening** | Value |\n'.repeat(30) + 'TAIL_MARKER';
  const view = await mount({ kind: 'message', id: 'markdown-source', role: 'assistant', text: 'Reply', sentReplyTo: 'source',
    conversationReply: { itemId: 'source', text, from: 'Peer' } }, 390, { onConversationReply: () => {} });
  try {
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    const open = expectQuoteLineAtTop(row, `Peer: ${text}`).querySelector<HTMLElement>(QUOTE_OPEN)!;
    expect(getComputedStyle(open).whiteSpace).toBe('nowrap');
    expect(getComputedStyle(open).textOverflow).toBe('ellipsis');
    expect(open.scrollWidth).toBeGreaterThan(open.clientWidth);
    expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
  } finally { view.dispose(); }
});

it('draws the reader\'s own delivered message with a file and words once each, at its measured height (#2629)', async () => {
  // The stored shape of a task started from a chat message: the words in a delivery envelope, the pasted text a folder
  // file linked after them.
  const view = await mount({ kind: 'message', id: 'own-delivery', role: 'user',
    text: '<gugu_delivery route="chat" msg="msg:own" from="Owner" from_id="user:owner" from_type="human" chat="1" chat_kind="group"><![CDATA[Are the results out?\n\n[pasted-text.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)]]></gugu_delivery>' });
  try {
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    expect(row.offsetHeight).toBe(messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!));
    expect(row.querySelectorAll('[data-attachment-chip]')).toHaveLength(1);
    expect(row.querySelectorAll('[data-user-card]')).toHaveLength(1);
    expect(row.textContent!.split('Are the results out?')).toHaveLength(2);
    const label = row.querySelector('[data-attachment-chip]')!.getBoundingClientRect();
    expect(label.bottom).toBeLessThanOrEqual(row.querySelector('[data-user-card]')!.getBoundingClientRect().top);
  } finally { view.dispose(); }
});

describe('agent-centered conversation bubbles', () => {
  it('keeps the same static brain from the first desktop frame through completion', () => {
    const host = document.createElement('div');
    const caches = createChatCaches();
    const ctx: MeasureCtx = { theme: buildChatTheme(DEFAULT_CONFIG), caches, width: 320, isCollapsed: () => false, expanded: () => false };
    const [phase, setPhase] = createSignal<'sending' | 'working' | 'done'>('sending');
    const dispose = render(() => <ConversationProcess measureCtx={() => ctx} anchorId="p" expanded={false}
      process={{ id: 'p', live: phase() !== 'done', sending: phase() === 'sending', startedAt: 0, endedAt: 3000 }} />, host);
    try {
      const brain = host.querySelector('svg');
      expect(brain).not.toBeNull();
      for (const next of ['working', 'done'] as const) {
        setPhase(next);
        expect(host.querySelector('svg')).toBe(brain);
        expect(host.querySelector('[data-slot="running-glyph"]')).toBeNull();
      }
      expect(host.textContent).toBe('3s');
    } finally { dispose(); caches.clearAll(); }
  });

  it('stops the running process clock while its view is hidden and reads the time once when shown again', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const host = document.createElement('div');
    document.body.append(host);
    const [shown, setShown] = createSignal(true);
    let reads = 0;
    const measureCtx: MeasureCtx = { theme: buildChatTheme(DEFAULT_CONFIG), caches: createChatCaches(), width: 320, isCollapsed: () => false, expanded: () => false };
    const dispose = render(() => <ViewShownContext.Provider value={shown}>
      <CommandsContext.Provider value={() => ({ conversationClock: () => { reads += 1; return 60_000 + reads * 1000; } })}>
        <ConversationProcess measureCtx={() => measureCtx} process={{ id: 'p', steps: 2, live: true, startedAt: 0 }} anchorId="p" expanded={false} />
      </CommandsContext.Provider>
    </ViewShownContext.Provider>, host);
    try {
      vi.advanceTimersByTime(3000);
      const ticking = reads;
      expect(ticking).toBeGreaterThanOrEqual(3);
      setShown(false);
      vi.advanceTimersByTime(10_000);
      expect(reads - ticking, 'no ticks while hidden').toBe(0);
      setShown(true);
      expect(reads - ticking, 'one read on showing').toBe(1);
      vi.advanceTimersByTime(1000);
      expect(reads - ticking).toBe(2);
    } finally { dispose(); host.remove(); vi.useRealTimers(); }
  });

  it('keeps an authorized system notice visible in a closed zero-step process header', () => {
    const host = document.createElement('div');
    host.style.width = '320px';
    document.body.append(host);
    const text = '消息已保留，助理就绪后回复。';
    const [pending, setPending] = createSignal(true);
    const measureCtx: MeasureCtx = { theme: buildChatTheme(DEFAULT_CONFIG), caches: createChatCaches(), width: 320, isCollapsed: () => false, expanded: () => false };
    const dispose = render(() => <CommandsContext.Provider value={() => ({ conversationProcessNotice: () => pending() ? { id: 'notice', text } : null })}>
      <ConversationProcess measureCtx={() => measureCtx} process={{ id: 'im:notice:process', steps: 0 }} anchorId="p" expanded={false} />
    </CommandsContext.Provider>, host);
    try {
      const header = host.querySelector<HTMLElement>('[data-conversation-process]')!;
      expect(header.textContent).toContain(text);
      expect(header.querySelector('[data-agent-conversation-message="notice"]')?.textContent).toBe(text);
      expect(header.offsetHeight).toBe(22);
      expect(header.getBoundingClientRect().width).toBeLessThanOrEqual(320);
      expect(host.textContent).not.toContain('0 steps');
      setPending(false);
      expect(header.textContent).not.toContain(text);
      expect(header.querySelector('[data-agent-conversation-message="notice"]')).toBeNull();
    } finally { dispose(); host.remove(); }
  });
  it.each([320, 600])('keeps the subject left and incoming agents right at width %s with matching measured geometry', async width => {
    for (const role of ['assistant', 'user'] as const) {
      const view = await mount({ kind: 'message', id: role, role, text: '你好，**一起讨论一下这个计划**。'.repeat(12), at: Date.now(), sentReplyTo: 'source', conversationReply: { itemId: 'source', text: '你好' } }, width);
      try {
        const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
        expect(row.dataset.side).toBe(role === 'assistant' ? 'left' : 'right');
        expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
        const bubble = row.querySelector<HTMLElement>('[data-user-card]')!;
        const name = row.querySelector<HTMLElement>('span[title]');
        // Explicit native and IM quotes open the bubble on either side, as a chat bubble's quote line does.
        expectQuoteLineAtTop(row, '你好');
        expect(row.textContent).not.toContain('你好↵');
        const actions = row.querySelector<HTMLElement>('[data-user-message-actions]')!;
        expect(actions.querySelectorAll('time')).toHaveLength(1);
        expect(actions.getBoundingClientRect().top).toBeGreaterThanOrEqual(bubble.getBoundingClientRect().bottom - 1);
        if (role === 'assistant') {
          expect(Math.abs(bubble.getBoundingClientRect().left - row.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
          expect(name).toBeNull();
          // 时间、复制那一行在气泡下面占着位置,鼠标停上去才显出来(设计稿 `.acts{opacity:0}`,owner 10-28)。
          // At rest: no pointer is over the page when a test starts (tests/support/browser-pointer-reset.ts).
          const copy = actions.querySelector('button')!;
          expect(getComputedStyle(copy).opacity).toBe('0');
        } else {
          expect(Math.abs(bubble.getBoundingClientRect().right - row.getBoundingClientRect().right)).toBeLessThanOrEqual(1);
          expect(getComputedStyle(bubble).backgroundColor).toBe('rgb(229, 237, 249)');
          // What the reader typed here carries no name row (owner 2026-11-07).
          expect(name).toBeNull();
          expect(actions.querySelector(QUOTE_LINE)).toBeNull();
        }
      } finally { view.dispose(); }
    }
  });
  it('folds a long subject bubble with a light fade and a show-all button in its actions row', async () => {
    for (const role of ['user', 'assistant'] as const) {
      const view = await mount({ kind: 'message', id: `long-${role}`, role, text: '这是一条很长的消息，用来验证折叠。\n\n'.repeat(60), at: Date.now() });
      try {
        const bubble = view.host.querySelector<HTMLElement>('[data-user-card]')!;
        const fade = bubble.querySelector<HTMLElement>(`.${cardFadeOverlay}`)!;
        const gradient = getComputedStyle(fade).backgroundImage;
        expect(gradient).toContain('linear-gradient');
        // 淡出色就是气泡自己的底色,❌ 原卡片那层深色。
        expect(gradient).toContain(getComputedStyle(bubble).backgroundColor);
        const expand = view.host.querySelector<HTMLButtonElement>('[data-expand-user-card]')!;
        expect(expand.dataset.expandUserCard).toBe(`long-${role}`);
        expect(expand.textContent).toBe('Show all');
        // 「展开全文」单起一行,在时间那一行上面(0 号图)。
        const actions = view.host.querySelector<HTMLElement>('[data-user-message-actions]')!;
        expect(actions.contains(expand)).toBe(false);
        expect(expand.getBoundingClientRect().bottom).toBeLessThanOrEqual(actions.getBoundingClientRect().top + 1);
        expect(expand.getBoundingClientRect().top).toBeGreaterThanOrEqual(bubble.getBoundingClientRect().bottom - 1);
        if (role === 'assistant') expect(Math.abs(expand.getBoundingClientRect().left - bubble.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
        expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      } finally { view.dispose(); }
    }
  });
  it('has no actions row for a process-only reply without a body', async () => {
    const view = await mount({ kind: 'message', id: 'empty', role: 'assistant', text: '', at: 1000,
      conversationProcess: { id: 'empty:process', startedAt: 1000, endedAt: 5000 } });
    try {
      expect(view.host.querySelector('[data-user-message-actions]')).toBeNull();
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });
  it('splits a reply into a process-only head and bubble-only bodies with matching measured heights', async () => {
    const process = { id: 'split:process', startedAt: 1000, endedAt: 9000 };
    const head = await mount({ kind: 'message', id: 'split:head', role: 'assistant', text: '两条都发了', at: 1000, conversationProcess: process, conversationPart: 'head' });
    try {
      expect(head.host.querySelector('span[title]')).toBeNull();
      expect(head.host.querySelector('[data-conversation-process]')).not.toBeNull();
      expect(head.host.querySelector('[data-user-card]')).toBeNull();
      expect(head.host.querySelector('[data-user-message-actions]')).toBeNull();
      expect(Math.abs(head.host.getBoundingClientRect().height - messageUnitDef.measure(head.item, head.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { head.dispose(); }
    // 中途的气泡不带时间那一行,收了口那一轮的最后一句才带(设计稿 0 号 tail,owner 10-28);两种都量得和画的一样高。
    const middle = await mount({ kind: 'message', id: 'middle', role: 'assistant', text: '中途汇报：前半段跑完了', at: 1000, conversationPart: 'body', conversationHead: 'split:head' });
    try {
      expect(middle.host.querySelector('[data-user-message-actions]')).toBeNull();
      expect(Math.abs(middle.host.getBoundingClientRect().height - messageUnitDef.measure(middle.item, middle.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { middle.dispose(); }
    const body = await mount({ kind: 'message', id: 'split', role: 'assistant', text: '两条都发了', at: 1000, conversationPart: 'body', conversationHead: 'split:head', conversationTail: true });
    try {
      expect(body.host.querySelector('span[title]')).toBeNull();
      expect(body.host.querySelector('[data-conversation-process]')).toBeNull();
      expect(body.host.querySelector('[data-user-card]')?.textContent).toContain('两条都发了');
      expect(body.host.querySelector('[data-user-message-actions] time')).not.toBeNull();
      expect(Math.abs(body.host.getBoundingClientRect().height - messageUnitDef.measure(body.item, body.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { body.dispose(); }
  });
  // A long agent name and a live process both want the head line. They lay out like flex items with flex-wrap: one line
  // when both fit (600px); otherwise the name keeps its line whole and the process row moves below it (phone widths).
  // Before, the process took its whole unwrapped width first and the name kept two or three characters.
  it.each([[320, true], [390, true], [600, false]] as const)('phone keeps a long name whole at %spx next to a live process (process below: %s), at the measured height', async (width, below) => {
    const name = 'Apps 详情页去掉右栏（审核卡片与评论入口）';
    const head = await mount({ kind: 'message', id: 'share:head', role: 'assistant', text: '', at: 1000,
      conversationProcess: { id: 'share:process', steps: 15, live: true, startedAt: Date.now() - 204_000 }, conversationPart: 'head' },
    width, { conversationAgentName: () => name }, undefined, { theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', agentConversation: true, phone: true, userGutter: 72 }) });
    try {
      const label = head.host.querySelector<HTMLElement>('span[title]')!;
      expect(label.title).toBe(name);
      expect(label.scrollWidth, 'the whole name is shown').toBeLessThanOrEqual(label.clientWidth);
      const process = head.host.querySelector<HTMLElement>('[data-conversation-process]')!.getBoundingClientRect();
      const nameBox = label.getBoundingClientRect();
      if (below) expect(process.top).toBeGreaterThanOrEqual(nameBox.bottom - 0.5);
      else expect(Math.abs((process.top + process.height / 2) - (nameBox.top + nameBox.height / 2))).toBeLessThanOrEqual(1);
      expect(process.right).toBeLessThanOrEqual(head.host.getBoundingClientRect().right + 0.5);
      expect(head.host.offsetHeight).toBe(messageUnitDef.measure(head.item, head.ctx, messageUnitDef.vars!));
    } finally { head.dispose(); }
  });
  it('shows the incoming sender only, without the quote, delivery chrome or avatars', async () => {
    const view = await mount({ kind: 'message', id: 'delivery', role: 'user', text: '<gugu_delivery route="chat" from="天天" from_id="user:other" chat="group" msg="msg:incoming"><reply_to msg="msg:sent" from_id="user:subject"><![CDATA[天天，你好。]]></reply_to><![CDATA[你好，我在。]]></gugu_delivery>' });
    try {
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      expect(row.textContent).toContain('天天');
      const incoming = row.querySelector<HTMLElement>('[data-user-card]')!;
      expect(getComputedStyle(incoming).backgroundColor).toBe('rgb(229, 237, 249)');
      row.style.colorScheme = 'dark';
      expect(getComputedStyle(incoming).backgroundColor).toBe('rgb(41, 57, 79)');
      expect(row.textContent).not.toContain('天天，你好。');
      expect(row.querySelectorAll('img')).toHaveLength(0);
      expect(row.textContent).not.toContain('来自');
      expect(row.querySelector('[data-user-card]')?.textContent).toContain('你好，我在。');
    } finally { view.dispose(); }
  });
  it('keeps batched deliveries attributed to their own incoming sender', async () => {
    const raw = ['天天', '小明'].map((name, index) => `<gugu_delivery route="chat" from="${name}" from_id="user:sender-${index}" msg="msg:${index}"><![CDATA[${name}发来的消息]]></gugu_delivery>`).join('\n');
    const view = await mount({ kind: 'message', id: 'batch', role: 'user', text: raw });
    try {
      const rows = [...view.host.querySelectorAll<HTMLElement>('[data-agent-conversation-message]')];
      expect(rows).toHaveLength(2);
      expect(rows.map(row => row.querySelector('span[title]')?.textContent)).toEqual(['天天', '小明']);
      expect(rows.every(row => row.dataset.side === 'right')).toBe(true);
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });

  it('keeps both delivery rows and the focused quote line when the second reply changes', async () => {
    const first = '<gugu_delivery route="chat" from="A" from_id="user:a" msg="msg:first"><![CDATA[first body]]></gugu_delivery>';
    const second = '<gugu_delivery route="chat" from="B" from_id="user:b" msg="msg:second"><reply_to msg="msg:older" from="Other" from_id="user:other"><![CDATA[old preview]]></reply_to><![CDATA[second body]]></gugu_delivery>';
    const message = { kind: 'message', id: 'batch', role: 'user', text: first + '\n' + second } as const;
    const reveal = vi.fn();
    const view = await mount(message, 320, { onConversationReply: reveal });
    try {
      const rows = () => view.host.querySelectorAll<HTMLElement>('[data-agent-conversation-message]');
      const [a, b] = rows();
      const open = expectQuoteLineAtTop(b!, 'Other: old preview').querySelector<HTMLButtonElement>(QUOTE_OPEN)!;
      open.focus();
      const next = { ...message, text: message.text.replace('old preview', 'new preview').replace('second body', 'updated body') };
      view.update(next);
      expect(rows()[0]).toBe(a);
      expect(rows()[1]).toBe(b);
      expect(b!.textContent).toContain('updated body');
      expect(document.activeElement).toBe(open);
      expect(b!.querySelector(QUOTE_LINE)?.textContent).toBe('Other: new preview');
      expect(Math.abs(view.host.offsetHeight - messageUnitDef.measure(normalizeMessage(next), view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      view.update({ ...message, text: next.text.replace('from="B" from_id="user:b"', 'from="C" from_id="user:c"').replace('msg:older', 'msg:other') });
      expect(rows()[1]!.querySelector('span[title]')?.textContent).toBe('C');
      rows()[1]!.querySelector<HTMLButtonElement>(QUOTE_OPEN)!.click();
      expect(reveal).toHaveBeenCalledExactlyOnceWith('other');
      view.update({ ...message, text: first });
      expect(rows()).toHaveLength(1);
      expect(rows()[0]!.textContent).toContain('first body');
      expect(view.host.querySelector(QUOTE_LINE)).toBeNull();
    } finally { view.dispose(); }
  });

  it('keeps each batched message reference attached to its own explicit reply', async () => {
    const reveal = vi.fn();
    const raw = '<gugu_delivery route="chat" from="Peer" from_id="user:peer" msg="msg:first"><![CDATA[first message]]></gugu_delivery>\n'
      + '<gugu_delivery route="chat" from="Peer" from_id="user:peer" msg="msg:second"><reply_to msg="msg:older" from="Other" from_id="user:other"><![CDATA[original message]]></reply_to><![CDATA[second message]]></gugu_delivery>';
    const view = await mount({ kind: 'message', id: 'batch-replies', role: 'user', text: raw }, 320, { onConversationReply: reveal });
    try {
      const rows = view.host.querySelectorAll('[data-agent-conversation-message]');
      expect(rows[0]!.querySelector(QUOTE_LINE)).toBeNull();
      expect(rows[1]!.querySelector('span[title="Peer"]')).toBeNull();
      expectQuoteLineAtTop(rows[1] as HTMLElement, 'Other: original message').querySelector<HTMLButtonElement>(QUOTE_OPEN)!.click();
      expect(reveal).toHaveBeenCalledExactlyOnceWith('older');
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });

  it('keeps the thought-network disclosure without timestamps, above the bubble, without extra row height', async () => {
    const view = await mount({ kind: 'message', id: 'reply', role: 'assistant', text: '你好，我在。', at: 1000,
      conversationProcess: { id: 'turn:process', startedAt: 1000, endedAt: 25000 } });
    try {
      const button = view.host.querySelector<HTMLButtonElement>('[data-conversation-process]')!;
      expect(button.parentElement!.querySelector('time')).toBeNull();
      const bubble = view.host.querySelector('[data-user-card]')!;
      expect(button.textContent).toBe('24s');
      expect(button.querySelector('svg')).not.toBeNull();
      expect(button.dataset.collapseId).toBe('turn:process');
      expect(button.dataset.collapseAnchor).toBe('reply');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(button.getAttribute('aria-label')).toBe('24s');
      expect(bubble.contains(button)).toBe(false);
      // owner 2026-10-27 原型:过程行在气泡上方 —— 正文在流式长高时,这一行不跟着往下挪。
      expect(button.parentElement!.getBoundingClientRect().bottom).toBeLessThanOrEqual(bubble.getBoundingClientRect().top);
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });
  it('writes the step count after the duration on the process line', async () => {
    const view = await mount({ kind: 'message', id: 'counted', role: 'assistant', text: '好了', conversationProcess: { id: 'counted:process', startedAt: 1000, endedAt: 75000, steps: 10 } });
    try {
      expect(view.host.querySelector('[data-conversation-process]')?.textContent).toBe('1m14s · 10 steps');
    } finally { view.dispose(); }
  });
  it('keeps a zero-body process clock without a disclosure arrow or action', async () => {
    const view = await mount({ kind: 'message', id: 'woken', role: 'assistant', text: 'The completion notice arrived.',
      conversationProcess: { id: 'woken:process', startedAt: 1000, endedAt: 3500, steps: 0, empty: true } });
    try {
      const process = view.host.querySelector<HTMLButtonElement>('[data-conversation-process]')!;
      expect(process.textContent).toBe('2s');
      expect(process.disabled).toBe(true);
      expect(process.hasAttribute('data-collapse-id')).toBe(false);
      expect(process.hasAttribute('aria-expanded')).toBe(false);
      expect(process.querySelector('svg')).not.toBeNull();
    } finally { view.dispose(); }
  });

  it('does not invent a duration for historical replies without both clock boundaries', async () => {
    const view = await mount({ kind: 'message', id: 'historical', role: 'assistant', text: '你好', conversationProcess: { id: 'old:process' } });
    try {
      const button = view.host.querySelector<HTMLButtonElement>('[data-conversation-process]')!;
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).not.toBeNull();
    } finally { view.dispose(); }
  });

  it('updates the existing bubble in place while keeping its brain control without a name', async () => {
    const initial: ChatMessage = { kind: 'message', id: 'stable-reply', role: 'assistant', text: '我现在去查一查。', streaming: true,
      conversationProcess: { id: 'weather:process', live: true, startedAt: Date.now() - 5000 } };
    const view = await mount(initial);
    try {
      const bubble = view.host.querySelector('[data-user-card]')!;
      const brain = view.host.querySelector('[data-conversation-process]')!;
      expect(view.host.querySelector('span[title="Codex 11"]')).toBeNull();
      view.update({ ...initial, text: '北京今天晴，气温适宜。' });
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      expect(view.host.querySelectorAll('[data-user-card]')).toHaveLength(1);
      expect(view.host.querySelector('[data-user-card]')).toBe(bubble);
      expect(view.host.querySelector('[data-conversation-process]')).toBe(brain);
      expect(bubble.textContent).toContain('北京今天晴');
      expect(bubble.textContent).not.toContain('我现在去查一查');
      expect(view.host.querySelector('span[title="Codex 11"]')).toBeNull();
      expect(brain.getBoundingClientRect().bottom).toBeLessThanOrEqual(bubble.getBoundingClientRect().top);
    } finally { view.dispose(); }
  });

  it('shows only the nickname for the owner of an incoming group delivery', async () => {
    const view = await mount({ kind: 'message', id: 'own-delivery', role: 'user', text: '<gugu_delivery route="chat" from="刘威 (gugu:111179)" from_id="user:owner" msg="msg:hello"><![CDATA[你好]]></gugu_delivery>' });
    try {
      expect(view.host.querySelector('span[title]')?.textContent).toBe('刘威');
      expect(view.host.textContent).not.toContain('111179');
      expect(view.host.textContent).not.toContain('gugu:');
    } finally { view.dispose(); }
  });

  it('draws a reply\'s quote on its bubble, never on its head', async () => {
    const quote = { itemId: 'src', text: '这是被引用的那条消息，'.repeat(12), from: '小王' };
    const quoted = await mount({ kind: 'message', id: 'send:head', role: 'assistant', text: '', at: Date.now(), conversationPart: 'head', sentReplyTo: 'src', conversationReply: quote,
      conversationProcess: { id: 'send:process', startedAt: 1000, endedAt: 2000 } }, 600, { onConversationReply: () => {} });
    const body = await mount({ kind: 'message', id: 'send:sent:a', role: 'assistant', text: '答你', at: Date.now(), conversationPart: 'body', sentReplyTo: 'src', conversationReply: quote });
    const plain = await mount({ kind: 'message', id: 'call:sent:b', role: 'assistant', text: '答你', at: Date.now(), conversationPart: 'body', conversationReply: quote });
    try {
      expect(quoted.host.querySelector(QUOTE_LINE)).toBeNull();
      expect(quoted.host.textContent).not.toContain('小王');
      const row = quoted.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(quoted.item, quoted.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      const bodyRow = body.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      expectQuoteLineAtTop(bodyRow, `小王: ${quote.text}`);
      expect(Math.abs(bodyRow.getBoundingClientRect().height - messageUnitDef.measure(body.item, body.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      // 没传 reply_to_message_id ⇒ 不画(❌ 猜)。
      expect(plain.host.querySelector(QUOTE_LINE)).toBeNull();
    } finally { quoted.dispose(); body.dispose(); plain.dispose(); }
  });
  it.each([false, true])('shows no sender for a quote without a known source (clickable: %s)', async clickable => {
    const view = await mount({ kind: 'message', id: 'reply', role: 'assistant', text: 'answer',
      sentReplyTo: 'source', conversationReply: { itemId: 'source', text: 'original words' } }, 600, clickable ? { onConversationReply: () => {} } : {});
    try {
      const line = expectQuoteLineAtTop(view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, 'original words');
      expect(line.textContent).not.toContain('刘威');
      expect(Boolean(line.querySelector(QUOTE_OPEN))).toBe(clickable);
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });

  it.each([
    [{ from: 'Peer' }, 'Peer: original words'],
    [{ fromId: 'user:owner' }, '刘威: original words'],
    [{ self: true }, 'Codex 11: original words'],
  ] as const)('uses known source identity %j for an explicit quote', async (identity, expected) => {
    const view = await mount({ kind: 'message', id: 'reply', role: 'assistant', text: 'answer',
      sentReplyTo: 'source', conversationReply: { itemId: 'source', text: 'original words', ...identity } }, 600, { onConversationReply: () => {} });
    try {
      expectQuoteLineAtTop(view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, expected);
    } finally { view.dispose(); }
  });

  it('clicks the exact quote anchor after a virtual row is reused', async () => {
    const onConversationReply = vi.fn();
    const quoted: ChatMessage = { kind: 'message', id: 'reply', role: 'assistant', text: 'reply', sentReplyTo: 'original-1', conversationReply: { itemId: 'original-1', text: 'same words' } };
    const view = await mount(quoted, 600, { onConversationReply });
    try {
      view.host.querySelector<HTMLButtonElement>(QUOTE_OPEN)!.click();
      expect(onConversationReply).toHaveBeenLastCalledWith('original-1');
      view.update({ ...quoted, id: 'reply-2', sentReplyTo: 'original-2', conversationReply: { itemId: 'original-2', text: 'same words' } });
      view.host.querySelector<HTMLButtonElement>(QUOTE_OPEN)!.click();
      expect(onConversationReply).toHaveBeenLastCalledWith('original-2');
    } finally { view.dispose(); }
  });
  it('mounts the actual Solid body with current identity and releases recycled row listeners', async () => {
    const targets: Parameters<NonNullable<ChatCommands['onMessageTextMount']>>[0][] = [];
    const cleanups: ReturnType<typeof vi.fn>[] = [];
    const first: ChatMessage = { kind: 'message', id: 'original', role: 'assistant', text: 'same words' };
    const view = await mount(first, 600, { onMessageTextMount: target => {
      targets.push(target);
      const cleanup = vi.fn(); cleanups.push(cleanup); return cleanup;
    } });
    try {
      expect(targets).toHaveLength(1);
      expect(targets[0]!.root.textContent).toBe('same words');
      expect(targets[0]!.sender?.()).toBe('Codex 11');
      expect(targets[0]!.root.querySelector('button')).toBeNull();
      view.update({ ...first, id: 'second', text: 'second words' });
      expect(cleanups[0]).toHaveBeenCalledOnce();
      expect(targets.at(-1)!.message().id).toBe('second');
      expect(targets.at(-1)!.root.textContent).toBe('second words');
    } finally { view.dispose(); }
    expect(cleanups.at(-1)).toHaveBeenCalledOnce();
  });
  it('does not expose a reference for direct model output even when a quote is present', async () => {
    const onConversationReply = vi.fn();
    const reference = 'gugu-session://task?message=opaque%2FID';
    const view = await mount({ kind: 'message', id: 'reply', role: 'assistant', text: 'follow up', conversationReply: { itemId: reference, text: 'original words', from: 'Agent', unloaded: true } }, 600, { onConversationReply });
    try {
      expect(view.host.querySelector(QUOTE_LINE)).toBeNull();
      expect(view.host.textContent).not.toContain('original words');
      expect(view.host.textContent).not.toContain('gugu-session:');
      expect(onConversationReply).not.toHaveBeenCalled();
      expect(Math.abs(view.host.firstElementChild!.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });
  it('truncates narration to 160 characters, folded onto at most two measured 23px desktop lines', async () => {
    const view = await mount({ kind: 'message', id: 'narration', role: 'assistant', text: 'word '.repeat(80), conversationNarration: true });
    try {
      const row = view.host.querySelector<HTMLElement>('[data-conversation-narration]')!;
      expect(row.textContent).toHaveLength(160);
      expect(row.offsetHeight).toBe(46);
      expect(getComputedStyle(row).fontSize).toBe('15px');
      expect(messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!)).toBe(46);
    } finally { view.dispose(); }
  });
  it('keeps whole graphemes in the narration preview and the original text for expansion', async () => {
    const view = await mount({ kind: 'message', id: 'narration', role: 'assistant', text: 'start', conversationNarration: true });
    try {
      for (const [prefix, tail, preview] of [
        ['i'.repeat(158), '😀!', '…'],
        ['i'.repeat(157), '👍🏽!', '…'],
        ['i'.repeat(156), '🧑‍💻!', '…'],
        ['i'.repeat(158), 'e\u0301!', '…'],
        ['', 'a' + '\u0301'.repeat(161), '…'],
        ['i'.repeat(157), '😀ab', '😀…'],
        ['i'.repeat(158), '😀', '😀'],
      ] as const) {
        const text = prefix + tail;
        view.update({ kind: 'message', id: 'narration', role: 'assistant', text, conversationNarration: true });
        const row = view.host.querySelector<HTMLButtonElement>('[data-conversation-narration] button')!;
        expect(row.textContent).toBe(prefix + preview);
        expect(row.title).toBe(text);
        if (text.length > 160) expect(row.getAttribute('aria-expanded')).toBe('false');
      }
    } finally { view.dispose(); }
  });
  it('opens the exact group message when the sender name is clicked', async () => {
    const onOpenSender = vi.fn();
    const chat = '22222222-2222-4222-8222-222222222222';
    const msg = '33333333-3333-4333-8333-333333333333';
    const view = await mount({ kind: 'message', id: 'source', role: 'user', text: `<gugu_delivery route="chat" chat_kind="group" from="Cleo" from_id="user:11111111-1111-4111-8111-111111111111" source_link="gugu-chat://${chat}/${msg}"><![CDATA[hello]]></gugu_delivery>` }, 600, { onOpenSender });
    try {
      const name = view.host.querySelector<HTMLButtonElement>('[data-slot="sender-name-link"]')!;
      expect(name.textContent).toBe('Cleo');
      expect(getComputedStyle(name).cursor).toBe('pointer');
      expect(name.querySelector('svg')).toBeNull();
      name.click();
      expect(onOpenSender).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId: chat, messageId: msg });
    } finally { view.dispose(); }
  });
  it('a sent bubble keeps a single destination inside its bottom while time and copy wait for hover', async () => {
    const view = await mount({ kind: 'message', id: 'call:sent:x', role: 'assistant', text: '完成', at: Date.now(), conversationPart: 'body',
      sentTo: { kind: 'chat', conversationId: null, whisper: false } });
    try {
      const actions = view.host.querySelector<HTMLElement>('[data-user-message-actions]')!;
      const note = view.host.querySelector<HTMLElement>('[data-user-card] [data-slot="sent-to"]')!;
      expect(actions.contains(note)).toBe(false);
      expect(note.getBoundingClientRect().width).toBeLessThanOrEqual(180);
      expect(note.textContent?.trim()).toBeTruthy();
      // 整行和「发到」都常亮(MBP 验收 10-28:之前整行被原气泡的 hover 规则藏了,「发到」跟着看不见)。
      expect(getComputedStyle(actions).opacity).toBe('1');
      expect(getComputedStyle(note).opacity).toBe('1');
      // Hidden at rest: no pointer is over the page when a test starts (tests/support/browser-pointer-reset.ts).
      const copy = actions.querySelector('button')!;
      expect(getComputedStyle(copy).opacity).toBe('0');
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });
});



describe('conversation density', () => {
  it.each([220, 320, 600])('keeps process and identity within the measured header at width %s', async width => {
    const view = await mount({ kind: 'message', id: 'header', role: 'assistant', text: '', conversationPart: 'head',
      conversationProcess: { id: 'p', startedAt: 0, endedAt: 75000, steps: 10 },
      sentReplyTo: 'source', conversationReply: { itemId: 'source', text: '真实来源' } }, width, { conversationAgentName: () => '这是一位名字很长的智能体' });
    try {
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      const process = row.querySelector<HTMLElement>('[data-conversation-process]')!.getBoundingClientRect();
      expect(process.right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 1);
      expect(process.bottom).toBeLessThanOrEqual(row.getBoundingClientRect().bottom + 1);
      // The quote is the reply bubble's, not the head's.
      expect(row.querySelector(QUOTE_LINE)).toBeNull();
    } finally { view.dispose(); }
  });
  it('hides a repeated speaker without leaving header space, including a distant reply', async () => {
    const original: ChatMessage = { kind: 'message', id: 'same', role: 'assistant', text: '继续', conversationPreviousSpeaker: '$agent' };
    const view = await mount(original);
    try {
      expect(view.host.querySelector('span[title="Codex 11"]')).toBeNull();
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      view.update({ ...original, sentReplyTo: 'older', conversationReply: { itemId: 'older', text: '前面的消息' } });
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      expect(view.host.querySelector('span[title="Codex 11"]')).toBeNull();
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      expectQuoteLineAtTop(row, '前面的消息');
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(normalizeMessage({ ...original, sentReplyTo: 'older', conversationReply: { itemId: 'older', text: '前面的消息' } }), view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
  });
  it('draws a split reply\'s quote on its bubble, not its head, and goes to that source', async () => {
    const reveal = vi.fn();
    const quote = { itemId: 'real-source', text: '原始私聊', from: 'Cleo' };
    const head: ChatMessage = { kind: 'message', id: 'head', role: 'assistant', text: '', conversationPart: 'head', sentReplyTo: 'real-source', conversationReply: quote };
    const reply: ChatMessage = { kind: 'message', id: 'body', role: 'assistant', text: '回复正文', conversationPart: 'body', conversationHead: 'head', conversationTail: true,
      sentReplyTo: 'real-source', conversationReply: quote };
    const view = await mount(head, 600, { onConversationReply: reveal }, reply);
    try {
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message="head"]')!;
      const body = view.host.querySelector<HTMLElement>('[data-agent-conversation-message="body"]')!;
      expect(row.querySelector(QUOTE_LINE)).toBeNull();
      const open = expectQuoteLineAtTop(body, 'Cleo: 原始私聊').querySelector<HTMLButtonElement>(QUOTE_OPEN)!;
      expect(Math.abs(body.getBoundingClientRect().height - messageUnitDef.measure(normalizeMessage(reply), view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      const box = open.getBoundingClientRect();
      expect(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(QUOTE_OPEN)).toBe(open);
      open.click(); expect(reveal).toHaveBeenCalledExactlyOnceWith('real-source');
    } finally { view.dispose(); }
  });
  it('goes to the source on a tap of the quote line, with no preview first', async () => {
    const reveal = vi.fn();
    const view = await mount({ kind: 'message', id: 'touch', role: 'assistant', text: '回复', sentReplyTo: 'source',
      conversationReply: { itemId: 'source', text: '触摸原文', from: 'Peer' } }, 320, { onConversationReply: reveal });
    try {
      const open = expectQuoteLineAtTop(view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, 'Peer: 触摸原文').querySelector<HTMLButtonElement>(QUOTE_OPEN)!;
      open.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })); open.click();
      expect(reveal).toHaveBeenCalledExactlyOnceWith('source');
    } finally { view.dispose(); }
  });
  it('truncates long destinations inside each bubble and mounts the existing host tooltip with full text', async () => {
    const cleanup = vi.fn();
    const targets: { root: HTMLElement; text: string }[] = [];
    const view = await mount({ kind: 'message', id: 'sent', role: 'assistant', text: '完成', conversationPart: 'body', sentTo:
      { kind: 'chat', conversationId: null, whisper: false, peer: '很长的群聊去处'.repeat(12) } }, 320, {
        onTooltipMount: target => { targets.push(target); return cleanup; },
      });
    try {
      const note = view.host.querySelector<HTMLElement>('[data-user-card] [data-slot="sent-to"]')!;
      expect(targets).toHaveLength(1);
      expect(targets[0]!.text).toContain('很长的群聊去处'.repeat(12));
      expect(note.getBoundingClientRect().width).toBe(180);
      expect(getComputedStyle(note).textOverflow).toBe('ellipsis');
      expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    } finally { view.dispose(); }
    expect(cleanup).toHaveBeenCalledOnce();
  });
});


it.each([320, 600])('paints a sent file as the existing left-side attachment card, opens its canonical link and measures it at width %s', async width => {
  const onOpenLink = vi.fn();
  const view = await mount({ kind: 'message', id: 'file:sent:receipt', role: 'assistant', text: 'proof.txt',
    sentAttachment: { messageId: 'receipt', name: 'proof.txt', href: 'gugu-file://proof' } }, width, { onOpenLink });
  try {
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    const card = row.querySelector<HTMLButtonElement>('[data-attachment-chip]')!;
    expect(row.dataset.side).toBe('left');
    expect(card.dataset.kind).toBe('file');
    expect(card.querySelector('.gg-file-row-name')?.textContent).toBe('proof.txt');
    expect(row.querySelector('[data-user-card]'), 'an attachment-only send has no empty text bubble').toBeNull();
    expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    card.click();
    expect(onOpenLink).toHaveBeenCalledWith('gugu-file://proof');
  } finally { view.dispose(); }
});

it.each([320, 600])('renders an injected original image instead of local-path instructions at width %s', async width => {
  const messageId = '11111111-2222-4333-8444-555555555555';
  const raw: ChatMessage = { kind: 'message', id: 'original-image', role: 'user', text: `<gugu_delivery route="chat" from="Owner" from_id="user:owner" msg="msg:${messageId}" chat="chat" chat_kind="dm"><![CDATA[Look at this\n[Folder file gugu-file://proof — instructions]\n[Image attached at local path: /private/agent/image.png]]]></gugu_delivery>` };
  const original = { text: 'Look at this', attachments: [{ id: `gugu-message-file://${messageId}`, name: 'original.png', kind: 'image' as const, href: 'gugu-file://proof' }] };
  const resolveAttachment = vi.fn(async () => 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=');
  const onOpenLink = vi.fn(), onViewAttachment = vi.fn();
  const view = await mount(normalizeMessage(raw, () => original), width, { resolveAttachment, onOpenLink, onViewAttachment });
  try {
    await expect.poll(() => view.host.querySelector('[data-attachment-chip] img')?.getAttribute('src')).toContain('data:image/gif');
    const card = view.host.querySelector<HTMLButtonElement>('[data-attachment-chip]')!;
    expect(card.dataset.kind).toBe('image');
    expect(card.title).toBe('original.png');
    expect(view.host.textContent).toContain('Look at this');
    expect(view.host.textContent).not.toContain('/private/agent');
    expect(view.host.textContent).not.toContain('Folder file');
    expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    // A picture opens in the viewer out of the thumbnail drawn here, not by following its link.
    card.click(); expect(onViewAttachment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thumb: card.querySelector('img') }));
    expect(onOpenLink).not.toHaveBeenCalled();
    expect(raw.text).toContain('/private/agent');
  } finally { view.dispose(); }

});


it('reviewer: a collapsed adjacent quote does not leave an empty repeated-speaker header', async () => {
  const base: ChatMessage = { kind: 'message', id: 'same-speaker', role: 'assistant', text: '继续回复', conversationPreviousSpeaker: '$agent' };
  const plain = await mount(base, 600);
  const reply = await mount({ ...base, id: 'same-speaker-reply',
    conversationReply: { itemId: 'preceding-message', text: '正上方那条' } }, 600, { onConversationReply: () => {} });
  try {
    const plainRow = plain.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    const replyRow = reply.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    expect(replyRow.querySelector(QUOTE_LINE)).toBeNull();
    const geometry = { plainHeight: plainRow.getBoundingClientRect().height, replyHeight: replyRow.getBoundingClientRect().height };
    console.info('REVIEW1071_COLLAPSED_HEADER', JSON.stringify(geometry));
    expect(geometry.replyHeight, 'collapsed quote must not create a blank header when neither name nor process is shown').toBe(geometry.plainHeight);
  } finally { plain.dispose(); reply.dispose(); }
});

it('reviewer: a sent file without a caption retains exactly one destination', async () => {
  const view = await mount({ kind: 'message', id: 'file:sent:receipt', role: 'assistant', text: 'proof.txt', conversationPart: 'body',
    sentAttachment: { messageId: 'receipt', name: 'proof.txt', href: 'gugu-file://proof' },
    sentTo: { kind: 'chat', conversationId: null, whisper: false, peer: '验收群' } });
  try {
    expect(view.host.querySelector('[data-attachment-chip]')).not.toBeNull();
    const destinations = view.host.querySelectorAll('[data-slot="sent-to"]');
    console.info('REVIEW1071_ATTACHMENT_DESTINATION', JSON.stringify({ destinations: destinations.length, text: view.item.text, attachments: view.item.attachments?.length }));
    expect(destinations.length, 'the new destination placement must cover attachment-only sends too').toBe(1);
  } finally { view.dispose(); }
});

it.each([220, 320, 600])('draws no quote on a repeated speaker\'s head beside its process at width %s', async width => {
  const view = await mount({ kind: 'message', id: 'same:head', role: 'assistant', text: '', conversationPart: 'head',
    conversationPreviousSpeaker: '$agent', sentReplyTo: 'older', conversationReply: { itemId: 'older', text: '旧消息', from: 'Peer' },
    conversationProcess: { id: 'same:process', startedAt: 1000, endedAt: 2000, steps: 1 } }, width, { onConversationReply: () => {} });
  try {
    expect(view.host.querySelector('span[title="Codex 11"]')).toBeNull();
    const process = view.host.querySelector<HTMLElement>('[data-conversation-process]')!;
    expect(view.host.querySelector(QUOTE_LINE)).toBeNull(); expect(view.host.textContent).not.toContain('旧消息');
    expect(process.getBoundingClientRect().right).toBeLessThanOrEqual(view.host.getBoundingClientRect().right + 1);
    expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
  } finally { view.dispose(); }
});
it.each([
  ['file', undefined], ['image', undefined], ['file', '文件说明'], ['image', '图片说明'],
] as const)('keeps one destination and measured geometry for a sent %s with caption %s', async (kind, caption) => {
  const view = await mount({ kind: 'message', id: `attachment:sent:${kind}`, role: 'assistant', text: 'proof', conversationPart: 'body',
    sentAttachment: { messageId: 'receipt', kind, name: kind === 'image' ? 'proof.png' : 'proof.txt', href: 'gugu-file://proof', caption },
    sentTo: { kind: 'chat', conversationId: null, whisper: false, peer: '很长的目标群名'.repeat(20) } }, 220);
  try {
    expect(view.host.querySelectorAll('[data-attachment-chip]')).toHaveLength(1);
    const destinations = view.host.querySelectorAll<HTMLElement>('[data-slot="sent-to"]');
    expect(destinations).toHaveLength(1);
    expect(destinations[0]!.getBoundingClientRect().width).toBeLessThanOrEqual(180);
    expect(destinations[0]!.getBoundingClientRect().height).toBe(18);
    expect(view.host.querySelectorAll('[data-user-card]')).toHaveLength(caption ? 1 : 0);
    if (!caption) expect(view.host.querySelector('[data-attachment-destination]')?.contains(destinations[0]!)).toBe(true);
    expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
  } finally { view.dispose(); }
});
function assertVisiblePrefix(element: HTMLElement, container: HTMLElement) {
  const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
  expect(node, 'text begins in a real painted node').not.toBeNull();
  const range = document.createRange(); range.setStart(node!, 0); range.setEnd(node!, 1);
  const glyph = range.getBoundingClientRect(); let left = container.getBoundingClientRect().left;
  let right = container.getBoundingClientRect().right, top = container.getBoundingClientRect().top, bottom = container.getBoundingClientRect().bottom;
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    const css = getComputedStyle(parent), box = parent.getBoundingClientRect();
    if (/(hidden|clip|auto|scroll)/.test(css.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
    if (/(hidden|clip|auto|scroll)/.test(css.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
    if (parent === container) break;
  }
  expect(glyph.left, 'first glyph is not clipped at the left edge').toBeGreaterThanOrEqual(left - 1);
  expect(glyph.right, 'first glyph is not clipped at the right edge').toBeLessThanOrEqual(right + 1);
  expect(glyph.top, 'first glyph is not clipped at the top').toBeGreaterThanOrEqual(top - 1);
  expect(glyph.bottom, 'first glyph is not clipped at the bottom').toBeLessThanOrEqual(bottom + 1);
  return { prefix: node!.textContent!.slice(0, 6), glyph: { left: glyph.left, right: glyph.right }, visible: { left, right } };
}
it.each(['Codex 1', 'Astra-3 · 交互设计', 'D20 · Computer Use'])('phone shows the full sender %s when there is space beside the process', async sender => {
  const view = await mount({ kind: 'message', id: 'sender', role: 'assistant', text: '', conversationPart: 'head',
    conversationProcess: { id: 'sender:work', startedAt: 0, endedAt: 6000, steps: 1 } }, 348 - 32,
    { conversationAgentName: () => sender, conversationAgentSession: () => 'session', onOpenSender: vi.fn() }, undefined, { theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', agentConversation: true, phone: true, userGutter: 72 }) });
  try {
    const name = view.host.querySelector<HTMLElement>('[data-slot="sender-name-link"]')!;
    // Reproduce the small difference between text measured on canvas and text painted in a WebView.
    name.style.letterSpacing = '0.5px';
    const process = view.host.querySelector<HTMLElement>('[data-conversation-process]')!.getBoundingClientRect();
    const box = name.getBoundingClientRect();
    expect(name.textContent).toBe(sender);
    expect(name.scrollWidth).toBe(name.clientWidth);
    expect(box.right).toBeLessThanOrEqual(process.left);
    expect(box.bottom).toBeGreaterThan(process.top);
    expect(process.right).toBeLessThanOrEqual(view.host.getBoundingClientRect().right);
  } finally { view.dispose(); }
});

it.each([188, 220, 320, 390, 600])('shared name and process prefixes stay visible at width %s', async width => {
  for (const role of ['assistant', 'user'] as const) {
    const raw: ChatMessage = { kind: 'message', id: `prefix-${role}`, role, text: role === 'user'
      ? '<gugu_delivery route="chat" from="这是一位名字非常长的另一位智能体ClaudeXYZ" from_id="user:peer"><![CDATA[hello]]></gugu_delivery>' : '',
      sentReplyTo: 'original', conversationReply: { itemId: 'original', text: 'Original' },
      ...(role === 'assistant' ? { conversationPart: 'head', conversationProcess: { id: 'p', startedAt: 0, endedAt: 75000, steps: 10 } } : {}) };
    const view = await mount(raw, width, { conversationAgentName: () => '这是一位名字非常长的智能体ClaudeXYZ' });
    try {
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, header = row.firstElementChild as HTMLElement;
      const name = header.querySelector<HTMLElement>('[title]')!;
      assertVisiblePrefix(name, header);
      expect(header.querySelector(QUOTE_LINE), 'the header holds no quote').toBeNull();
      const process = header.querySelector<HTMLElement>('[data-conversation-process]');
      if (process) assertVisiblePrefix(process.querySelector('span')!, header);
    } finally { view.dispose(); }
  }
});
it.each([188, 220, 320, 390, 600])('destination prefix stays visible and capped at width %s', async width => {
  const view = await mount({ kind: 'message', id: 'destination-prefix', role: 'assistant', text: 'Done', conversationPart: 'body',
    sentTo: { kind: 'chat', conversationId: null, whisper: false, peer: '非常长的接收群名字'.repeat(20) } }, width);
  try {
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, target = row.querySelector<HTMLElement>('[data-slot="sent-to"]')!;
    assertVisiblePrefix(target, row);
    expect(target.getBoundingClientRect().width).toBeLessThanOrEqual(180);
    expect(getComputedStyle(target).textOverflow).toBe('ellipsis');
  } finally { view.dispose(); }
});

it.each([188, 220, 320, 600])('opens a repeated speaker\'s bubble with its quote line at width %s', async width => {
  for (const source of ['delivery', 'tool', 'native-input'] as const) {
    const reveal = vi.fn(), target = source === 'native-input' ? 'gugu-session://11111111-1111-4111-8111-111111111111?message=original' : 'original';
    const raw: ChatMessage = { kind: 'message', id: `repeat-${source}`, role: source === 'tool' ? 'assistant' : 'user', at: 1700000000000,
      text: source === 'delivery' ? '<gugu_delivery route="chat" from="Peer" from_id="user:peer"><![CDATA[follow-up]]></gugu_delivery>' : 'follow-up',
      conversationPreviousSpeaker: source === 'delivery' ? 'user:peer' : source === 'tool' ? '$agent' : '$owner',
      ...(source === 'tool' ? { sentReplyTo: target } : {}), conversationReply: { itemId: target, text: 'Exact original', from: 'Other' } };
    const view = await mount(raw, width, { onConversationReply: reveal });
    const plain = await mount({ ...raw, conversationReply: undefined, sentReplyTo: undefined }, width);
    try {
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      const open = expectQuoteLineAtTop(row, 'Other: Exact original').querySelector<HTMLButtonElement>(QUOTE_OPEN)!;
      // The line and its gap are all the quote adds: a header is drawn for neither.
      expect(Math.abs(row.getBoundingClientRect().height - plain.host.firstElementChild!.getBoundingClientRect().height - 28)).toBeLessThanOrEqual(1);
      expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      open.click(); expect(reveal).toHaveBeenCalledExactlyOnceWith(target);
      open.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })); open.click();
      expect(reveal).toHaveBeenCalledTimes(2); expect(reveal).toHaveBeenLastCalledWith(target);
    } finally { view.dispose(); plain.dispose(); }
  }
});
it.each([188, 220, 320, 600])('keeps the quote line above the words and the measured height at width %s', async width => {
  const texts = ['ok', '一二三四五六七八九十'.repeat(3), 'a line that runs long enough to reach the end of the bubble '.repeat(3), 'first\n\nsecond paragraph', 'see:\n\n```\ncode()\n```'];
  for (const [index, text] of texts.entries()) {
    const target = 'gugu-session://11111111-1111-4111-8111-111111111111?message=original';
    const view = await mount({ kind: 'message', id: `mark-${index}`, role: 'user', at: 1700000000000, text, conversationPreviousSpeaker: '$owner',
      conversationReply: { itemId: target, text: 'Original', from: 'Other' } }, width, { onConversationReply: () => {} });
    try {
      const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
      expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
      expect(row.querySelector('[data-user-card-expandable]')).toBeNull();
      expectQuoteLineAtTop(row, 'Other: Original');
    } finally { view.dispose(); }
  }
});
it('keeps the quote line at the top of a folded bubble, clear of its fade', async () => {
  const target = 'gugu-session://11111111-1111-4111-8111-111111111111?message=original';
  const reveal = vi.fn();
  const view = await mount({ kind: 'message', id: 'mark-folded', role: 'user', at: 1700000000000, text: '这是一条很长的消息，用来验证折叠。\n\n'.repeat(30),
    conversationPreviousSpeaker: '$owner', conversationReply: { itemId: target, text: 'Original', from: 'Other' } }, 320, { onConversationReply: reveal });
  try {
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!;
    expect(row.querySelector('[data-user-card-expandable]')).not.toBeNull();
    expect(Math.abs(row.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    const open = expectQuoteLineAtTop(row, 'Other: Original').querySelector<HTMLButtonElement>(QUOTE_OPEN)!, box = open.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(QUOTE_OPEN)).toBe(open);
    open.click(); expect(reveal).toHaveBeenCalledExactlyOnceWith(target);
  } finally { view.dispose(); }
});
it('binds the message menu to the file strip of a message of files alone', async () => {
  const mountMenu = vi.fn(() => undefined);
  const view = await mount({ kind: 'message', id: 'files-alone', role: 'user', text: '', at: 1700000000000, conversationPreviousSpeaker: '$owner',
    attachments: [{ id: 'a', name: 'picture.png', kind: 'image' }] }, 600, { onMessageTextMount: mountMenu });
  try {
    expect(view.host.querySelector('[data-user-card]')).toBeNull();
    const strip = view.host.querySelector<HTMLElement>('.gg-file-rows')!;
    expect(mountMenu).toHaveBeenCalled();
    const target = (mountMenu.mock.calls.at(-1) as unknown as [{ root: HTMLElement; menuRoot?: HTMLElement }])[0];
    expect(target.root).toBe(strip); expect(target.menuRoot).toBe(strip); expect(target.root.isConnected).toBe(true);
  } finally { view.dispose(); }
});
it('mounts the host quote line with the host\'s words, and remounts it when the quote changes', async () => {
  const cleanup = vi.fn(), targets: Parameters<NonNullable<ChatCommands['onQuoteLineMount']>>[0][] = [];
  const mountLine = vi.fn((target: Parameters<NonNullable<ChatCommands['onQuoteLineMount']>>[0]) => { targets.push(target); return cleanup; });
  const reveal = vi.fn();
  const raw: ChatMessage = { kind: 'message', id: 'host-reference', role: 'assistant', text: 'follow-up', at: 1700000000000,
    sentReplyTo: 'original', conversationReply: { itemId: 'original', text: 'Original', from: 'Other' } };
  const view = await mount(raw, 320, { onQuoteLineMount: mountLine, quoteLineText: content => `«${content}»`, onConversationReply: reveal });
  try {
    expect(mountLine).toHaveBeenCalledTimes(1);
    expect(targets[0]).toMatchObject({ sender: 'Other', text: '«Original»', mine: false });
    const line = view.host.querySelector<HTMLElement>(QUOTE_LINE)!;
    expect(targets[0]!.root).toBe(line);
    // The host paints the line: no words of the plain line underneath.
    expect(line.textContent).toBe('');
    expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
    targets[0]!.onOpen!(); expect(reveal).toHaveBeenCalledExactlyOnceWith('original');
    view.update({ ...raw, conversationReply: { itemId: 'original', text: 'Changed', from: 'Other' } });
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(cleanup).toHaveBeenCalledTimes(1); expect(mountLine).toHaveBeenCalledTimes(2);
    expect(targets.at(-1)!.text).toBe('«Changed»');
    expect(view.host.querySelectorAll(QUOTE_LINE)).toHaveLength(1);
  } finally { view.dispose(); }
  expect(cleanup).toHaveBeenCalledTimes(2);
});
it('names a quoted message this transcript does not hold by what the host read of it, never as gone before that', async () => {
  const targets: Parameters<NonNullable<ChatCommands['onQuoteLineMount']>>[0][] = [];
  const mountLine = vi.fn((target: Parameters<NonNullable<ChatCommands['onQuoteLineMount']>>[0]) => { targets.push(target); });
  const words = vi.fn<NonNullable<ChatCommands['quoteLineText']>>((content, quoted) => quoted.gone ? 'gone' : content || (quoted.unloaded ? 'original' : 'gone'));
  const [read, setRead] = createSignal<QuotedMessage | undefined>(undefined);
  const view = await mount({ kind: 'message', id: 'tool:sent:elsewhere-reply', role: 'assistant', text: 'follow-up', at: 1700000000000, sentReplyTo: 'elsewhere',
    conversationReply: { itemId: 'elsewhere', messageId: 'elsewhere', text: '', unloaded: true } }, 600, { onQuoteLineMount: mountLine, quoteLineText: words }, undefined,
    { quotedMessage: id => id === 'elsewhere' ? read() : undefined });
  try {
    expect(targets.at(-1)).toMatchObject({ sender: null, text: 'original', messageId: 'elsewhere' });
    expect(words).toHaveBeenLastCalledWith('', { messageId: 'elsewhere', gone: undefined, unloaded: true });
    setRead({ from: 'Y视界', fromId: 'user:y', content: 'the words', gone: false });
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(targets.at(-1)).toMatchObject({ sender: 'Y视界', text: 'the words', messageId: 'elsewhere' });
    setRead(null);
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(targets.at(-1)).toMatchObject({ sender: null, text: 'original' });
    setRead({ from: 'Y视界', fromId: 'user:y', content: 'the words', gone: true });
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(targets.at(-1)).toMatchObject({ sender: 'Y视界', text: 'gone' });
  } finally { view.dispose(); }
});
it.each([188, 220, 320])('keeps a completed duration and step count on one line without reserving a sender row, at width %s', async width => {
  const view = await mount({ kind: 'message', id: 'compact-process', role: 'assistant', text: '', conversationPart: 'head',
    conversationProcess: { id: 'compact-process:work', startedAt: 0, endedAt: 6000, steps: 1 },
    sentReplyTo: 'source', conversationReply: { itemId: 'source', text: 'Original' } }, width, { conversationAgentName: () => 'Claude 1 with a deliberately long sender name' });
  try {
    const row = view.host.querySelector<HTMLElement>('[data-agent-conversation-message]')!, header = row.firstElementChild as HTMLElement;
    const process = header.querySelector<HTMLElement>('[data-conversation-process]')!;
    expect(process.getBoundingClientRect().height, 'time and steps are an atomic line').toBe(22);
    expect(view.host.offsetHeight).toBe(messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!));
    expect(view.host.querySelector('span[title]')).toBeNull();
    expect(process.textContent).toContain('6s · 1 step');
    expect(process.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 1);
    assertVisiblePrefix(process, header);
  } finally { view.dispose(); }
});

it.each([390, 600])('keeps background controls beside the duration, without the agent name, at width %s', async width => {
  const view = await mount({ kind: 'message', id: 'review-background', role: 'assistant', text: '', conversationPart: 'head',
    conversationProcess: { id: 'review-background:work', startedAt: 0, endedAt: 6000, steps: 1 }, sentReplyTo: 'source', conversationReply: { itemId: 'source', text: 'Original' } },
    width, { conversationAgentName: () => 'Claude 1 with a deliberately long sender name '.repeat(3) }, undefined,
    { background: { ownerId: 'review-background', expanded: false, commands: [{ id: 'cmd', launchToolCallId: 'call', taskId: 'bg', name: 'sleep 30' }], subagents: [] } });
  try {
    const process = view.host.querySelector<HTMLElement>('[data-conversation-process]')!.getBoundingClientRect();
    const bg = view.host.querySelector<HTMLElement>('[data-slot="background-tasks-pill"]')!.getBoundingClientRect();
    expect(Math.abs((process.top + process.bottom) / 2 - (bg.top + bg.bottom) / 2), 'background metadata keeps the process line').toBeLessThanOrEqual(1);
    expect(view.host.querySelector('span[title]')).toBeNull();
    expect(bg.right).toBeLessThanOrEqual(view.host.getBoundingClientRect().right + 1);
    expect(view.host.offsetHeight).toBe(messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!));
  } finally { view.dispose(); }
});

it.each([300, 360, 390, 430])('keeps the background pill on one line when it renders a hair wider than it measured, at width %s', async width => {
  const view = await mount({ kind: 'message', id: 'wider-background', role: 'assistant', text: '', conversationPart: 'head', conversationPreviousSpeaker: '$agent',
    conversationProcess: { id: 'wider-background:work', live: true, startedAt: Date.now() - 4000, steps: 1 } }, width, {}, undefined,
    { background: { ownerId: 'wider-background', expanded: false, commands: [], subagents: [{ id: 's', launchToolCallId: 'launch', name: 'Look into it', completedSteps: 0, calls: [], elapsedMs: 4000 }] } });
  try {
    // Another font or pixel ratio can paint every glyph a little wider than the canvas measured it; the measure knows nothing of letter-spacing.
    const wider = document.createElement('style');
    wider.textContent = '[data-slot="background-tasks-pill"] { letter-spacing: 0.02px; }';
    view.host.append(wider);
    const process = view.host.querySelector<HTMLElement>('[data-conversation-process]')!.getBoundingClientRect();
    const pill = view.host.querySelector<HTMLElement>('[data-slot="background-tasks-pill"]')!;
    const label = pill.firstElementChild as HTMLElement, text = label.getBoundingClientRect();
    expect(label.getClientRects()).toHaveLength(1);
    expect(text.height, 'the label is one line').toBeLessThanOrEqual(22);
    expect(label.scrollWidth, 'with room left on the row, no word is cut').toBeLessThanOrEqual(label.clientWidth);
    expect(Math.min(process.bottom, text.bottom) - Math.max(process.top, text.top) > 0 && Math.min(process.right, text.right) - Math.max(process.left, text.left) > 0,
      'the label does not sit on the process header').toBe(false);
    expect(Math.abs(view.host.getBoundingClientRect().height - messageUnitDef.measure(view.item, view.ctx, messageUnitDef.vars!))).toBeLessThanOrEqual(1);
  } finally { view.dispose(); }
});

it.each(['#1', '12345678', '12345678-1234-4567-9999-555555555555'])('gives the quote host the actual receipt for an unloaded %s', async reference => {
  const mountLine = vi.fn<NonNullable<ChatCommands['onQuoteLineMount']>>();
  const sent = { chat_id: 'topic-b', id: 'outgoing' } as NonNullable<ChatMessage['sentMessages']>[number];
  const [read, setRead] = createSignal<QuotedMessage | undefined>();
  const lookup = vi.fn((key: string) => key === 'sent:outgoing' ? read() : undefined);
  const view = await mount({ kind: 'message', id: 'tool:sent:outgoing', role: 'assistant', text: 'follow-up',
    sentReplyTo: reference, sentMessages: [sent], conversationReply: { itemId: reference, text: '', unloaded: true } },
  320, { onQuoteLineMount: mountLine }, undefined, { quotedMessage: lookup });
  try {
    const sentReply = mountLine.mock.calls[0]?.[0].sentReply;
    expect(sentReply).toMatchObject({ chatId: 'topic-b', messageId: 'outgoing' });
    const bubble = view.host.querySelector<HTMLElement>('[data-user-card]')!;
    const before = bubble.getBoundingClientRect().width;
    setRead({ content: 'The original sentence is much longer than the reply.', from: 'Reader', fromId: null, gone: false });
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(bubble.getBoundingClientRect().width).toBeGreaterThan(before);
    expect(mountLine).toHaveBeenCalledTimes(1);
    expect(lookup).not.toHaveBeenCalledWith(reference);
    expect(mountLine.mock.calls[0]?.[0].messageId).toBeUndefined();
  } finally { view.dispose(); }
});
