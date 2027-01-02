import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { afterEach, expect, it, vi } from 'vitest';
import { createChatContext, createChatState, createChatView, buildChatTheme, DEFAULT_CONFIG } from '@gugu/session-chat-ui';
import type { AcpChatStore } from '../../features/sessions/acp/acp-chat-store';
import { useSessionMessageQuotes } from '../../features/sessions/acp/use-session-message-quotes';
import { getSessionQuote } from '../../features/sessions/acp/session-quote-draft';
import { finishRendererContentMenu, RENDERER_CONTENT_MENU_OPEN, RENDERER_MESSAGE_MENU_OPEN } from '@/lib/contentContextMenu';
import type { RendererContentContextMenu, RendererMessageMenu } from '@/lib/contentContextMenu';
import { FORWARD_PIECES_OPEN } from '@/components/chat/forwardToChats';
import { platform } from '@/platform';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { userEvent } from 'vitest/browser';
import { SelectionLineLayer } from '../../features/sessions/annotations/selection-line';
import { sessionAnnotations } from '../../features/sessions/annotations/session-annotations';
import { ChatStoreProvider } from '@/store/chatContext';
import { chatStore } from '../../../../../../../tests/support/testHarness';
// project-selectors / open-web-link read the store through app-state-ref, which app-state binds when it loads;
// this test loaded app-state only through them, so load it here as before.
import '@renderer/lib/stores/app-state';

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@/platform', () => ({ platform: { writeClipboardText: vi.fn() } }));

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => { vi.useRealTimers(); harness?.cleanup(); document.getSelection()?.removeAllRanges(); });

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

async function mountMessage(phone = true, shown: { text?: string; attachments?: Array<{ id: string; name: string; mimeType: 'image/png' }> } = {}) {
  const store = { sessionId: 'task-a', setDraftText: vi.fn(), chatState: { transcript: { state: { committedTurns: [] } } } } as unknown as AcpChatStore;
  function Harness() {
    const parent = useRef<HTMLDivElement>(null);
    const quotes = useSessionMessageQuotes(store, useRef(null), { phone });
    useEffect(() => {
      const context = createChatContext({ locale: () => 'en-US', theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 48, agentConversation: true }) });
      const state = createChatState(context);
      state.transcript.history.seed([{ id: 'turn', seq: 1, initiator: 'user', items: [{ kind: 'message', id: 'source', role: 'user', seq: 0, text: shown.text ?? 'Original message words', ...(shown.attachments ? { attachments: shown.attachments } : {}) }] }]);
      const view = createChatView({ context, state, parent: parent.current!, commands: { onMessageTextMount: quotes.onMessageTextMount, resolveAttachment: async (one: { id: string }) => shown.attachments?.some(each => each.id === one.id) ? PNG : null } });
      return () => view.dispose();
    }, [quotes.onMessageTextMount]);
    return <div ref={parent} style={{ width: 390, height: 500 }} />;
  }
  harness = createReactHarness();
  const findBubble = () => harness.container.querySelector<HTMLElement>('[data-user-card="source"]');
  const findViewport = () => findBubble()?.closest<HTMLElement>('[data-chat-scroll]');
  let deliveredScrolls = 0;
  let deliveredTop = 0;
  const onScroll = (event: Event) => {
    deliveredScrolls++;
    const viewport = findViewport();
    if (viewport && event.target === viewport) deliveredTop = viewport.scrollTop;
  };
  document.addEventListener('scroll', onScroll, true);
  try {
    await harness.render(<Harness />);
    // The browser can write the layout's scrollTop before delivering the scroll event that cancels a hold.
    // Wait for the real viewport and that delivery, then for its geometry and scroll events to stop changing.
    await until('the measured message viewport has delivered its scroll position', () => {
      const viewport = findViewport();
      return { height: viewport?.clientHeight, scrollTop: viewport?.scrollTop, deliveredTop };
    }, ({ height, scrollTop, deliveredTop }) => !!height && scrollTop === deliveredTop);
    await untilStable('the message bubble and native scroll delivery have settled', () => {
      const viewport = findViewport();
      const rect = findBubble()?.getBoundingClientRect();
      return { rect: rect?.toJSON(), scrollTop: viewport?.scrollTop, scrollHeight: viewport?.scrollHeight, deliveredScrolls };
    });
  } finally { document.removeEventListener('scroll', onScroll, true); }
  const bubble = findBubble()!;
  const text = bubble.querySelector<HTMLElement>('[data-conversation-text]')!;
  return { store, bubble, text };
}

// Solid's conditional children can emit empty Text markers before the actual message.
function messageWords(text: HTMLElement): Text {
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.textContent === 'Original message words'
      ? NodeFilter.FILTER_ACCEPT
      : NodeFilter.FILTER_SKIP,
  });
  const words = walker.nextNode();
  if (!(words instanceof Text)) throw new Error('Original message words were not rendered as text');
  return words;
}

function touch(target: HTMLElement, type: string, x = 20, y = 20) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', clientX: x, clientY: y }));
}

it('lifts the bubble into the chat\'s message menu from phone bubble padding: copy, quote and forward', async () => {
  const { store, bubble } = await mountMessage();
  const requests: RendererMessageMenu[] = [];
  const capture = (event: Event) => requests.push((event as CustomEvent<RendererMessageMenu>).detail);
  const forwards: unknown[] = [];
  const forward = (event: Event) => forwards.push((event as CustomEvent).detail);
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  window.addEventListener(FORWARD_PIECES_OPEN, forward);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    touch(bubble, 'pointerdown');
    await vi.advanceTimersByTimeAsync(501);
    expect(requests).toHaveLength(1);
    const menu = requests[0];
    expect(menu.lift?.bubble).toBe(bubble);
    expect(menu.lift?.mine).toBe(true);
    expect(menu.onEditMessage).toBeUndefined();
    expect(menu.onForkSession).toBeUndefined();
    menu.onForward?.();
    expect(forwards).toEqual([[{ kind: 'text', sender: null, text: 'Original message words' }]]);
    // Quoted as the chat quotes: a card with its source, never `> ` lines in the typed words.
    menu.onQuoteToComposer?.();
    expect(store.setDraftText).not.toHaveBeenCalled();
    expect(getSessionQuote(store)).toMatchObject({ source: { kind: 'session', sessionId: 'task-a', itemId: 'source' }, text: 'Original message words' });
  } finally {
    window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
    window.removeEventListener(FORWARD_PIECES_OPEN, forward);
  }
});

it('offers the whole message on text hold and cancels a hold when scrolling or unmounting', async () => {
  const { bubble, text } = await mountMessage();
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    touch(text, 'pointerdown');
    await vi.advanceTimersByTimeAsync(501);
    expect(capture).toHaveBeenCalledTimes(1);
    const menu = capture.mock.calls[0][0].detail as RendererMessageMenu;
    expect(menu.content).toBe('Original message words');
    expect(menu.lift?.selection?.text).toBe('Original message words');
    capture.mockClear();
    touch(text, 'pointerup');
    touch(bubble, 'pointerdown');
    touch(bubble, 'pointermove', 40, 20);
    await vi.advanceTimersByTimeAsync(501);
    expect(capture).not.toHaveBeenCalled();
    touch(bubble, 'pointerdown');
    harness.cleanup();
    await vi.advanceTimersByTimeAsync(501);
    expect(capture).not.toHaveBeenCalled();
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

it.each(['before', 'after'] as const)('handles an Android context menu arriving %s the hold timer only once', async timing => {
  const { bubble } = await mountMessage();
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    touch(bubble, 'pointerdown');
    if (timing === 'after') await vi.advanceTimersByTimeAsync(501);
    bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    await vi.advanceTimersByTimeAsync(501);
    expect(capture).toHaveBeenCalledOnce();
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

// @@@menu-target: what an Android hold pressed, whatever Android does under the hold before its own contextmenu.
it('keeps a held link the link when Android selects under the hold before its contextmenu', async () => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  const { bubble } = await mountMessage(true, { text: 'Original message words [web](https://example.com/)' });
  const link = bubble.querySelector<HTMLAnchorElement>('a[href]')!;
  const capture = vi.fn((event: Event) => (event as CustomEvent<RendererMessageMenu>).detail);
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    touch(link, 'pointerdown');
    const range = document.createRange();
    range.selectNodeContents(link);
    document.getSelection()!.addRange(range);
    link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    expect(capture).toHaveBeenCalledOnce();
    expect(capture.mock.results[0]!.value).toMatchObject({ about: 'link', onCopyLink: expect.any(Function), onOpenLinkSystem: expect.any(Function) });
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

// @@@message-menu-file: a task's own upload opens its menu from the hold itself, once, with or without Android's contextmenu.
it.each([false, true])('opens a held upload\'s file menu from the hold (Android contextmenu after it: %s)', async native => {
  const picture = { id: 'upload-1', name: 'photo.png', mimeType: 'image/png' as const };
  const { bubble } = await mountMessage(true, { attachments: [picture] });
  const chip = bubble.ownerDocument.querySelector<HTMLElement>('[data-message-file="upload-1"]')!;
  const capture = vi.fn((event: Event) => (event as CustomEvent<RendererMessageMenu>).detail);
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    touch(chip, 'pointerdown');
    await vi.advanceTimersByTimeAsync(501);
    // The hold opened it itself, before any contextmenu of Android's.
    expect(capture).toHaveBeenCalledOnce();
    if (native) chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    expect(capture).toHaveBeenCalledOnce();
    expect(capture.mock.results[0]!.value).toMatchObject({ about: 'image', onDownload: expect.any(Function) });
    expect(capture.mock.results[0]!.value.onForward).toBeUndefined();
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

// @@@hold-claim: Android's contextmenu for a hold, even after the lift, is that hold's; a hold cancelled leaves nothing to claim.
async function heldUpload() {
  const picture = { id: 'upload-1', name: 'photo.png', mimeType: 'image/png' as const };
  const { bubble } = await mountMessage(true, { attachments: [picture] });
  const chip = bubble.ownerDocument.querySelector<HTMLElement>('[data-message-file="upload-1"]')!;
  const menuEvent = () => chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  touch(chip, 'pointerdown');
  await vi.advanceTimersByTimeAsync(501);
  return { chip, menuEvent };
}

it("opens a held upload once when Android sends its contextmenu after the lift", async () => {
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    const { chip, menuEvent } = await heldUpload();
    expect(capture).toHaveBeenCalledOnce();
    touch(chip, 'pointerup');
    chip.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
    menuEvent();
    expect(capture).toHaveBeenCalledOnce();
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

it.each(['keyboard on the held file', 'any request elsewhere'] as const)('opens a later menu after a held upload was closed: %s', async later => {
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    const { chip, menuEvent } = await heldUpload();
    expect(capture).toHaveBeenCalledOnce();
    touch(chip, 'pointerup');
    chip.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
    if (later === 'keyboard on the held file') {
      // Escape closes the menu; the menu key asks again, with no pointer.
      chip.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      chip.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
      menuEvent();
    } else {
      // Nothing pressed in between (an assistive request): a menu for another target is its own.
      const bubble = chip.ownerDocument.querySelector<HTMLElement>('[data-user-card="source"]')!;
      bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    }
    expect(capture).toHaveBeenCalledTimes(2);
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

it('opens a right press after a held upload was cancelled', async () => {
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    const { chip, menuEvent } = await heldUpload();
    expect(capture).toHaveBeenCalledOnce();
    touch(chip, 'pointercancel');
    chip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 2, clientX: 20, clientY: 20 }));
    menuEvent();
    expect(capture).toHaveBeenCalledTimes(2);
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

// @@@hold-claim: a padding hold is owed its own contextmenu, never one a link inside the message asks for by itself.
it('opens a link\'s menu asked for by itself after a padding hold was closed, on the first request', async () => {
  const { bubble } = await mountMessage(true, { text: 'Original message words [web](https://example.com/)' });
  const link = bubble.querySelector<HTMLAnchorElement>('a[href]')!;
  const capture = vi.fn((event: Event) => (event as CustomEvent<RendererMessageMenu>).detail);
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    touch(bubble, 'pointerdown');
    await vi.advanceTimersByTimeAsync(501);
    expect(capture).toHaveBeenCalledOnce();
    touch(bubble, 'pointerup');
    bubble.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
    // No key, no press on the card: a request of its own (an assistive one) for the link.
    link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture.mock.results[1]!.value).toMatchObject({ about: 'link' });
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

it('offers copying for selected text on Android and keeps its handle adjustments', async () => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  const { text } = await mountMessage();
  const capture = vi.fn();
  window.addEventListener(RENDERER_CONTENT_MENU_OPEN, capture);
  try {
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = document.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    text.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(capture).toHaveBeenCalledOnce();
    const request = (capture.mock.calls[0][0] as CustomEvent<RendererContentContextMenu>).detail;
    expect(request.items.filter(item => 'id' in item).map(item => item.id)).toEqual(['copy']);
    expect(!!request.selectionRange).toBe(true);
    const node = messageWords(text);
    selection.setBaseAndExtent(node, 0, node, 8);
    finishRendererContentMenu(request.requestId, 'copy');
    await Promise.resolve();
    expect(platform.writeClipboardText).toHaveBeenLastCalledWith('Original');
  } finally { window.removeEventListener(RENDERER_CONTENT_MENU_OPEN, capture); }
});

it('leaves the Android context-menu event available if the text range disappears after the press', async () => {
  const android = vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  const { text } = await mountMessage();
  // Recorded, not swallowed: the menu handler must not throw to leave the event alone.
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
  const onContextMenu = vi.fn();
  window.addEventListener('error', onError, true);
  document.body.addEventListener('contextmenu', onContextMenu);
  try {
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = document.getSelection()!;
    selection.addRange(range);
    text.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 2 }));
    selection.removeAllRanges();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    text.dispatchEvent(event);
    expect(errors).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    expect(onContextMenu).toHaveBeenCalledExactlyOnceWith(event);
  } finally {
    android.mockRestore();
    window.removeEventListener('error', onError, true);
    document.body.removeEventListener('contextmenu', onContextMenu);
  }
});

it('offers the selection menu for selected text on the phone web build', async () => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
  vi.mocked(platform.writeClipboardText).mockResolvedValue(undefined);
  const { text } = await mountMessage();
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = document.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    text.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(capture).toHaveBeenCalledOnce();
    const request = (capture.mock.calls[0][0] as CustomEvent<RendererMessageMenu>).detail;
    expect(request.about).toBe('selection');
    // A phone's selection is copied only (its quote and comment come with the phone's own change).
    expect(request.onQuoteToComposer).toBeUndefined();
    expect(request.onCommentSelection).toBeUndefined();
    request.onCopy?.();
    await Promise.resolve();
    expect(platform.writeClipboardText).toHaveBeenLastCalledWith('Original message words');
  } finally { window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture); }
});

it('offers 引用 and 评论 on a desktop selection: the comment at the selection, into the task\'s draft; the whole message is still quoted', async () => {
  const draft = sessionAnnotations.forSession('task-a');
  draft.clear();
  const layerHost = document.createElement('div');
  document.body.append(layerHost);
  const layer = createRoot(layerHost);
  await act(async () => layer.render(<ChatStoreProvider value={chatStore()}><SelectionLineLayer /></ChatStoreProvider>));
  const { text } = await mountMessage(false);
  const capture = vi.fn();
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  try {
    const range = document.createRange();
    const words = messageWords(text);
    range.setStart(words, 0); range.setEnd(words, 'Original message'.length);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
    const box = range.getBoundingClientRect();
    text.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom }));
    const request = (capture.mock.calls[0][0] as CustomEvent<RendererMessageMenu>).detail;
    expect(request.onQuoteToComposer).toBeDefined();
    await act(async () => request.onCommentSelection!());
    await until('the numbered comment box at the selection', () => document.querySelector('[data-selection-line] [data-annotation-editor]')?.textContent?.includes('1') ?? false);
    await userEvent.keyboard('Say why');
    await userEvent.keyboard('{Enter}');
    await until('the comment joined the draft', () => draft.items.length === 1);
    expect(draft.items[0]).toMatchObject({ kind: 'message', messageId: 'source', authorId: null, authorName: expect.any(String), text: 'Original message', annotation: 'Say why', number: 1 });
    expect(document.querySelector('[data-selection-line]')).toBeNull();
    document.getSelection()!.removeAllRanges();
    text.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom }));
    const whole = (capture.mock.calls[1][0] as CustomEvent<RendererMessageMenu>).detail;
    expect(whole.onCommentSelection).toBeUndefined();
    expect(whole.onQuoteToComposer).toBeDefined();
  } finally {
    window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
    draft.clear();
    await act(async () => layer.unmount());
    layerHost.remove();
  }
});
