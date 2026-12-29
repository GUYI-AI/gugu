// Real pointer/keyboard interactions inside the opaque iframe, not writes to its document.
import { createChatContext, createChatState } from '@gugu/session-chat-ui';
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view';
import { Markdown } from '@/components/markdown/Markdown';
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle';
import { act, useCallback, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHistoryWindow, type FetchHistoryPage } from '@/store/chatHistoryWindow';
import { MAX_WINDOW } from '@/store/chatMessageWindow';
import { MessageList, type MessageListRowProps } from '@/components/chat/MessageList';
import { useChatHistoryPagination } from '@/components/chat/useChatHistoryPagination';
import { readOnlyRowProps } from '@/components/chat/readOnlyRowProps';
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { announceMessageGone } from '@/lib/messageGone';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { afterEach, expect, it, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
import '@renderer/lib/stores/app-state';

// The history fixture owns every message. Neither reading a star nor its toolbar is part of this test.
vi.mock('@/components/chat/useMessageStarActions', () => ({
  useMessageStarActions: () => ({ starred: false, onStar: undefined }),
}));

const PAGE = `<style>
body { padding: 14px; }
h2 { margin: 0 0 12px; }
section { min-height: 160px; border: 1px solid var(--border); border-radius: 12px; padding: 16px; background: var(--surface); }
button { color: inherit; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 6px 12px; }
@media (max-width: 500px) { section { min-height: 220px; } }
</style>
<section><h2>Interactive counter</h2>
<label><input id="toggle" type="checkbox"> Enable counter</label>
<p><output id="count">0</output> increments</p>
<button id="plus" type="button">+1</button>
<a href="https://example.org/chart">Open reference</a></section>
<script>
const point = element => { const r = element.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
const report = probe => parent.postMessage({
  probe, count: Number(count.textContent), checked: toggle.checked, width: innerWidth,
  points: { toggle: point(toggle), plus: point(plus), link: point(document.querySelector('a')) },
}, '*');
toggle.addEventListener('change', () => report('counter-state'));
plus.addEventListener('click', () => { if (toggle.checked) count.textContent = Number(count.textContent) + 1; report('counter-state'); });
addEventListener('load', () => report('counter-load'));
addEventListener('resize', () => report('counter-state'));
</script>`;
const CONTENT = 'Before the counter.\n\n```html-render\n' + PAGE + '\n```\n\nAfter the counter.';
const cleanups: (() => void)[] = [];
const themeBefore = document.documentElement.dataset.theme;
afterEach(() => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  if (themeBefore) document.documentElement.dataset.theme = themeBefore;
  else delete document.documentElement.dataset.theme;
});

function hostFor(theme: string, width: number) {
  document.documentElement.dataset.theme = theme;
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;height:${innerHeight}px;overflow:auto;background:var(--bg);color:var(--fg)`;
  return host;
}

function bubble(theme: string, width: number, mine: boolean) {
  const host = hostFor(theme, width);
  const root = createRoot(host);
  cleanups.push(() => { root.unmount(); host.remove(); });
  root.render(<><div style={{ padding: 24, width: '100%', containerType: 'inline-size' }}>
    <div data-testid="counter-bubble" style={{ ...buildBubbleStyle(mine, false, width === 390), width: width === 390 ? 310 : 410 }}>
      <Markdown trust="chat" content={CONTENT} onAccent={mine} />
    </div>
  </div><div style={{ height: 5000 }} /></>);
  return { host, scroller: host };
}

function transcript() {
  const host = hostFor('light', 620);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 0 } });
  const state = createChatState(context);
  const texts = [CONTENT, CONTENT, ...Array.from({ length: 100 }, (_, i) => ('Transcript filler ' + i + '. ').repeat(16))];
  state.transcript.history.seed(texts.map((text, i) => ({
    id: 'turn-' + i, seq: i + 1, initiator: 'user', outcome: { kind: 'done' },
    items: [{ kind: 'message', id: 'message-' + i, seq: 0, role: 'assistant', text }],
  })));
  const surface = host.appendChild(document.createElement('div'));
  surface.style.cssText = 'height:100%;display:flex';
  const root = createRoot(surface);
  const unmount = () => { root.unmount(); state.dispose(); context.dispose(); host.remove(); };
  cleanups.push(unmount);
  state.scroll.set({ kind: 'anchor', itemId: 'message-0', edge: 'top', offset: -16 });
  root.render(<SurfaceShownContext.Provider value={true}><AgentConversationView context={context} state={state} /></SurfaceShownContext.Provider>);
  return { host, hide: () => act(async () => root.render(
    <SurfaceShownContext.Provider value={false}><AgentConversationView context={context} state={state} /></SurfaceShownContext.Provider>,
  )) };
}

type Point = { x: number; y: number };
type CounterReading = { checked: boolean; count: number; width: number; points: Record<'toggle' | 'plus' | 'link', Point> };

async function trustedClick({ x, y }: Point) {
  // Vitest runs the app in a same-origin, sometimes scaled, outer test iframe.
  const runner = window.frameElement?.getBoundingClientRect();
  const point = { x: runner ? runner.left + x * runner.width / innerWidth : x, y: runner ? runner.top + y * runner.height / innerHeight : y, button: 'left' as const, clickCount: 1 };
  await cdp().send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point });
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
}

function watchCounter() {
  const loads: MessageEventSource[] = [];
  const frameLoads: HTMLIFrameElement[] = [];
  const values = new Map<MessageEventSource, CounterReading>();
  const listen = (e: MessageEvent) => {
    if (!e.source || !['counter-load', 'counter-state'].includes(e.data?.probe)) return;
    if (e.data.probe === 'counter-load') loads.push(e.source);
    values.set(e.source, e.data);
  };
  const frameLoaded = (e: Event) => { if (e.target instanceof HTMLIFrameElement && e.target.matches('.gg-md-page')) frameLoads.push(e.target); };
  document.addEventListener('load', frameLoaded, true);
  window.addEventListener('message', listen);
  cleanups.push(() => { window.removeEventListener('message', listen); document.removeEventListener('load', frameLoaded, true); });
  const reading = (frame: HTMLIFrameElement) => frame.contentWindow && values.get(frame.contentWindow);
  return {
    loads, frameLoads,
    value(frame: HTMLIFrameElement) {
      const state = reading(frame);
      return state && { count: state.count, checked: state.checked };
    },
    async click(frame: HTMLIFrameElement, which: keyof CounterReading['points']) {
      const target = () => {
        const read = reading(frame);
        if (!read || read.width !== frame.clientWidth) return null;
        const control = read.points[which], bounds = frame.getBoundingClientRect();
        const point = { x: bounds.left + control.x, y: bounds.top + control.y };
        return document.elementFromPoint(point.x, point.y) === frame ? point : null;
      };
      await trustedClick(await present('the live control is drawn and can receive input', target));
    },
  };
}

async function present<T>(label: string, read: () => T, ready: (value: T) => boolean = Boolean): Promise<NonNullable<T>> {
  await until(label, read, ready);
  return read()!;
}

const expand = (box: HTMLElement) => box.querySelector<HTMLButtonElement>('.gg-md-html-render__expand')!;
const dialog = () => document.querySelector<HTMLElement>('.gg-md-page-dialog[role="dialog"]');
const frameInside = (host: HTMLElement) => host.querySelector('iframe');
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); };

async function enter(frame: HTMLIFrameElement, counter: ReturnType<typeof watchCounter>) {
  await counter.click(frame, 'toggle');
  await until('the reader turned on the switch', () => counter.value(frame)?.checked === true);
  for (let i = 1; i <= 3; i++) {
    await counter.click(frame, 'plus');
    await until('the click incremented the counter to ' + i, () => counter.value(frame)?.count === i);
  }
  expect(counter.value(frame)).toEqual({ checked: true, count: 3 });
}

async function capture(name: string) {
  const stage = import.meta.env.VITE_HTML_RENDER_CAPTURE;
  if (stage) await page.screenshot({ path: '__screenshots__/html-frame-' + stage + '-' + name + '.png' });
}

it.each([
  ['light', true, 960], ['light', false, 960], ['dark', true, 960], ['dark', false, 960], ['light', true, 390],
] as const)('preserves live counter and layout in a %s mine=%s %spx chat bubble', async (theme, mine, width) => {
  await page.viewport(width, 700);
  const name = theme + '-' + (mine ? 'own' : 'other') + '-' + width;
  const counter = watchCounter();
  const { host, scroller } = bubble(theme, width, mine);
  const frame = await present('the counter has loaded', () => frameInside(host), value => !!value && counter.loads.length === 1);
  const parent = frame.parentElement;
  const box = frame.closest<HTMLElement>('.gg-md-html-render')!;
  const { srcdoc } = frame;
  await enter(frame, counter);
  await capture(name + '-inline');
  const height = box.offsetHeight;
  const scrollTop = scroller.scrollTop;
  await page.elementLocator(expand(box)).click();
  const enlarged = (await present('the expanded page is visible', () => dialog()?.querySelector('iframe')))!;
  await until('the expanded counter has loaded', () => !!counter.value(enlarged));
  await capture(name + '-expanded');
  expect.soft(enlarged).toBe(frame);
  expect.soft(enlarged.parentElement).toBe(parent);
  expect.soft(enlarged.srcdoc).toBe(srcdoc);
  expect.soft(counter.value(enlarged)).toEqual({ checked: true, count: 3 });
  expect.soft(box.offsetHeight).toBe(height);
  const overlay = dialog()!;
  expect.soft(overlay.getBoundingClientRect().right).toBeLessThanOrEqual(width);
  expect.soft(getComputedStyle(overlay).backgroundColor).toBe(getComputedStyle(host).backgroundColor);
  await counter.click(enlarged, 'plus');
  await settle();
  expect.soft(counter.value(enlarged)).toEqual({ checked: true, count: 4 });
  await page.elementLocator(overlay.querySelector('button')!).click();
  await settle();
  expect.soft(document.activeElement).toBe(expand(box));
  expect.soft(scroller.scrollTop).toBe(scrollTop);
  expect.soft(box.offsetHeight).toBe(height);
  expect.soft(frame.parentElement).toBe(parent);
  await capture(name + '-closed');
  expect.soft(counter.value(frame)).toEqual({ checked: true, count: 4 });
  scroller.scrollTop = 4000;
  await settle();
  expect.soft(frame.isConnected).toBe(true);
  scroller.scrollTop = 0;
  const back = (await present('the page is visible again', () => frameInside(host)))!;
  expect.soft(back).toBe(frame);
  expect.soft(counter.value(back)).toEqual({ checked: true, count: 4 });
  expect.soft(counter.loads).toHaveLength(1);
  expect.soft(counter.frameLoads).toEqual([frame]);
});

it('keeps only the interacted transcript page after its row scrolls out of the virtual window', async () => {
  await page.viewport(960, 700);
  const counter = watchCounter();
  const { host, hide } = transcript();
  await until('initial transcript figures', () => host.querySelectorAll('iframe').length === 2);
  const [touched, ...untouched] = host.querySelectorAll('iframe');
  const parent = touched!.parentElement;
  const scroller = host.querySelector<HTMLElement>('[data-chat-scroll]')!;
  await enter(touched!, counter);
  await page.elementLocator(expand(touched!.closest<HTMLElement>('.gg-md-html-render')!)).click();
  const enlarged = (await present('the transcript expands', () => dialog()?.querySelector('iframe')))!;
  expect.soft(enlarged).toBe(touched);
  await until('the expanded transcript counter has loaded', () => !!counter.value(enlarged));
  expect.soft(counter.value(enlarged)).toEqual({ checked: true, count: 3 });
  await counter.click(enlarged, 'plus');
  await page.elementLocator(dialog()!.querySelector('button')!).click();
  scroller.scrollTop = scroller.scrollHeight;
  await until('the untouched transcript row is virtualized away', () => untouched.every(frame => !frame.isConnected));
  expect.soft(touched!.isConnected).toBe(true);
  scroller.scrollTop = 0;
  await until('the virtualized transcript returns', () => host.querySelectorAll('iframe').length === 2);
  expect.soft(frameInside(host)).toBe(touched);
  expect.soft(touched!.parentElement).toBe(parent);
  expect.soft(counter.value(frameInside(host)!)).toEqual({ checked: true, count: 4 });
  expect([...host.querySelectorAll('iframe')].some(frame => untouched.includes(frame))).toBe(false);
  expect.soft(counter.frameLoads.filter(frame => frame === touched)).toHaveLength(1);
  // Switching away releases even a retained transcript tab, not just one removed from React.
  await hide();
  await until('leaving the transcript releases the interacted iframe', () => !touched!.isConnected);
});

it('closes by Escape inside the frame, the native scrim, and a worked-on link', async () => {
  await page.viewport(960, 700);
  const counter = watchCounter();
  const { host } = bubble('light', 620, false);
  const frame = (await present('counter is mounted', () => frameInside(host)))!;
  const box = frame.closest<HTMLElement>('.gg-md-html-render')!;
  async function open() {
    await page.elementLocator(expand(box)).click();
    return (await present('the expanded page is visible', () => dialog()?.querySelector('iframe')))!;
  }
  const first = await open();
  await counter.click(first, 'toggle');
  expect(document.activeElement).toBe(first);
  await userEvent.keyboard('{Escape}');
  await settle();
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(expand(box));

  // Put a real unrelated action under the native scrim. Neither the pointer nor the click reaches it.
  const under = host.appendChild(document.createElement('button'));
  under.className = 'window-drag-region';
  under.style.cssText = 'position:fixed;top:0;left:0;width:20px;height:20px';
  const drag = () => getComputedStyle(under).getPropertyValue('-webkit-app-region');
  let passedThrough = 0;
  under.addEventListener('pointerdown', () => { passedThrough++; });
  under.addEventListener('click', () => { passedThrough++; });
  await open();
  expect(drag()).toBe('no-drag');
  expect(document.elementFromPoint(5, 5)).toBe(under);
  await trustedClick({ x: 5, y: 5 });
  await settle();
  expect(dialog()).toBeNull();
  expect(passedThrough).toBe(0);
  expect(drag()).toBe('drag');
  expect(document.activeElement).toBe(expand(box));

  const last = await open();
  const calls: boolean[] = [];
  const oldOpen = window.open;
  window.open = () => (calls.push(dialog() === null), null);
  cleanups.push(() => { window.open = oldOpen; });
  await counter.click(last, 'link');
  await until('the link opens after closing the dialog', () => calls.length === 1);
  expect(calls).toEqual([true]);
});

it('plays the inline page but omits the expand button without native popover support', async () => {
  const prototype = HTMLElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, 'showPopover')!;
  Object.defineProperty(prototype, 'showPopover', { value: undefined, configurable: true });
  cleanups.push(() => Object.defineProperty(prototype, 'showPopover', original));
  const counter = watchCounter();
  const { host } = bubble('light', 620, false);
  const frame = await present('the inline counter loads', () => frameInside(host), value => !!value && counter.loads.length === 1);
  expect(host.querySelector('.gg-md-html-render__expand')).toBeNull();
  await enter(frame, counter);
});

const GROUP = 'g-render-figures'
const PAGER_ACCOUNT = 'figure-reader'
const MESSAGE_COUNT = 180
const touchedId = 'm-179'
const untouchedId = 'm-178'

function pagedHistory() {
  const messages = Array.from({ length: MESSAGE_COUNT }, (_, i) => message({
    id: 'm-' + (i + 1), seq: i + 1, chat_id: GROUP, sender_user_id: 'another-member',
    content: i === 178 || i === 177 ? CONTENT : ('History item ' + (i + 1) + ' ').repeat(12),
  }))
  const history = new ChatHistoryWindow(PAGER_ACCOUNT);
  history.reset(GROUP, messages);
  const readPage: FetchHistoryPage = async (_chat, direction, cursor, limit) => direction === 'older'
    ? messages.filter(msg => msg.seq < cursor).slice(-limit)
    : messages.filter(msg => msg.seq > cursor).slice(0, limit);
  const append = (count: number, long = false) => {
    const base = messages.length;
    const added = Array.from({ length: count }, (_, i) => message({
      id: 'new-' + (base + i + 1), seq: base + i + 1, chat_id: GROUP, sender_user_id: 'another-member',
      content: long ? ('A new group message with more text. ').repeat(100) : 'New group reply ' + i,
    }));
    messages.push(...added);
    history.update(rows => [...rows, ...added]);
  };
  return { history, readPage, append };
}

function GroupHistory({ history, readPage }: ReturnType<typeof pagedHistory>) {
  const window = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const [scrollerGeneration, scrollerChanged] = useReducer((n: number) => n + 1, 0);
  const setScrollElement = useCallback((el: HTMLElement | Window | null) => {
    scrollerRef.current = el instanceof HTMLElement ? el : null;
    scrollerChanged();
  }, []);
  const [atBottom, setAtBottom] = useState(true);
  const [resetKey, setResetKey] = useState('group-first');
  const { messages } = window;
  const rows = messages.map(msg => ({ type: 'message' as const, message: msg }));
  const rowProps: MessageListRowProps = readOnlyRowProps({ rows, messages, isRoomChat: true, memberProfiles: {}, topicAnchors: undefined });
  useChatHistoryPagination({ resetKey, messages, enabled: true, shown: true, scrollerRef, scrollerGeneration, atBottom, window,
    loadOlder: async () => { await history.load('older', readPage); },
    loadNewer: async () => { await history.load('newer', readPage); },
  });
  return <div style={{ height: 630, width: 580, display: 'flex', flexDirection: 'column' }}>
    <button type="button" onClick={() => setResetKey('group-other')}>Switch chat</button>
    <MessageList rows={rows} rowProps={rowProps} resetKey={resetKey} scrollerRef={setScrollElement} onAtBottomChange={setAtBottom} />
  </div>;
}

async function runGroupEdges(history: ChatHistoryWindow, scroller: HTMLElement, older: boolean, stop: () => boolean) {
  // The flow list first extends its mounted slice. Reaching the edge of that local slice is not yet a server page.
  for (let n = 0; n < 36 && !stop(); n++) {
    await act(async () => {
      scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) / 2);
      await settle();
      scroller.scrollTop = older ? 0 : scroller.scrollHeight;
      await settle();
    });
  }
  const window = history.getSnapshot();
  const seen = window.messages.map(msg => msg.seq);
  expect(stop(), `history ${seen[0]}–${seen.at(-1)}, ${window.navigation}, scroll ${scroller.scrollTop}`).toBe(true);
}

it('keeps the touched group message across automatic pagination that drops its live row, but releases deleted or exited pages', async () => {
  await page.viewport(960, 700);
  const counter = watchCounter();
  const setup = pagedHistory();
  const harness = createReactHarness();
  cleanups.push(harness.cleanup);
  await renderWithAppProviders(harness, <GroupHistory {...setup} />, { auth: { id: PAGER_ACCOUNT } });
  const find = (id: string) => harness.container.querySelector<HTMLIFrameElement>(`[data-msg-id="${id}"] iframe`);
  const touched = await present('initial interactive group message', () => find(touchedId));
  const untouched = await present('initial untouched group message', () => find(untouchedId));
  const parent = touched.parentElement;
  const row = touched.closest<HTMLElement>('[data-msg-id]')!;
  const scroller = touched.closest<HTMLElement>('[data-unread-stream-surface]')!;
  await act(async () => { touched.scrollIntoView({ block: 'center' }); await settle(); });
  await act(async () => enter(touched, counter));
  const inWindow = () => setup.history.getSnapshot().messages.some(msg => msg.id === touchedId);
  await runGroupEdges(setup.history, scroller, true, () => !inWindow());
  expect(setup.history.getSnapshot().messages).toHaveLength(MAX_WINDOW);
  expect(untouched.isConnected).toBe(false);
  expect(touched.isConnected).toBe(true);
  expect(row.getBoundingClientRect().height).toBe(0);
  expect(row.hasAttribute('aria-posinset')).toBe(false);
  expect(touched.parentElement).toBe(parent);
  await runGroupEdges(setup.history, scroller, false, inWindow);
  await until('the returned group row is visible again', () => !!find(touchedId));
  expect(find(touchedId)).toBe(touched);
  expect(counter.value(touched)).toEqual({ checked: true, count: 3 });
  expect(counter.frameLoads.filter(frame => frame === touched)).toHaveLength(1);

  await runGroupEdges(setup.history, scroller, true, () => !inWindow());
  announceMessageGone(GROUP, undefined, { accountId: PAGER_ACCOUNT, messageId: touchedId });
  await until('authoritative deletion removes the parked group frame', () => !touched.isConnected);
  await page.getByRole('button', { name: 'Switch chat' }).click();
  expect(harness.container.contains(row)).toBe(false);
});


it('keeps an expanded group page alive when new messages push the original row out of view', async () => {
  await page.viewport(960, 700);
  const counter = watchCounter();
  const setup = pagedHistory();
  const harness = createReactHarness();
  cleanups.push(harness.cleanup);
  const draw = (shown: boolean) => renderWithAppProviders(harness,
    <SurfaceShownContext.Provider value={shown}><GroupHistory {...setup} /></SurfaceShownContext.Provider>,
    { auth: { id: PAGER_ACCOUNT } },
  );
  await draw(true);
  const frame = await present('the group page opens inline', () => harness.container.querySelector<HTMLIFrameElement>(`[data-msg-id="${touchedId}"] iframe`));
  const anchor = frame.closest<HTMLElement>('.gg-md-html-render')!;
  const row = frame.closest<HTMLElement>('[data-msg-id]')!;
  const scroller = frame.closest<HTMLElement>('[data-unread-stream-surface]')!;
  const parent = frame.parentElement;
  const srcdoc = frame.srcdoc;
  await page.elementLocator(expand(anchor)).click();
  const popover = dialog()!;
  expect(popover.querySelector('iframe')).toBe(frame);
  expect(document.activeElement).toBe(popover.querySelector('button'));
  expect(counter.value(frame)).toEqual({ checked: false, count: 0 });
  // Let live arrivals push the inline location beyond the intersection margin before the page itself ever takes focus.
  await act(async () => { setup.append(8, true); await settle(); });
  await until('the inline location is now far above the viewport', () => anchor.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top - 400);
  await settle();
  expect(dialog()).toBe(popover);
  expect(popover.matches(':popover-open')).toBe(true);
  expect(counter.value(frame)).toEqual({ checked: false, count: 0 });
  await enter(frame, counter);

  // The real message window can also evict the old message. The same figure stays connected, visible in the top layer.
  await act(async () => { setup.append(MAX_WINDOW); await settle(); });
  expect(setup.history.getSnapshot().messages.some(msg => msg.id === touchedId)).toBe(false);
  expect(row.hasAttribute('aria-posinset')).toBe(false);
  expect(dialog()).toBe(popover);
  expect(frame.parentElement).toBe(parent);
  expect(frame.srcdoc).toBe(srcdoc);
  expect(counter.value(frame)).toEqual({ checked: true, count: 3 });
  expect(counter.frameLoads.filter(value => value === frame)).toHaveLength(1);
  await expect.element(page.elementLocator(popover.querySelector('button')!)).toBeVisible();
  const scrolled = scroller.scrollTop;
  await page.elementLocator(popover.querySelector('button')!).click();
  expect(scroller.scrollTop).toBe(scrolled);
  expect(dialog()).toBeNull();
  expect(counter.value(frame)).toEqual({ checked: true, count: 3 });

  await runGroupEdges(setup.history, scroller, true, () => setup.history.getSnapshot().messages.some(msg => msg.id === touchedId));
  await until('the interactive row returns to the visible list', () => row.hasAttribute('aria-posinset'));
  expect(frame.isConnected).toBe(true);
  expect(counter.value(frame)).toEqual({ checked: true, count: 3 });
  await page.elementLocator(expand(anchor)).click();
  expect(dialog()).toBe(popover);
  await draw(false);
  await until('leaving the entire chat closes and releases the live page', () => !frame.isConnected && dialog() === null);
});
