import { createRoot, type Root } from 'react-dom/client';
import { useSyncExternalStore } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, cdp } from 'vitest/browser';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { DesktopLiveWindow } from '../../features/live-window/DesktopLiveWindow';
import { LiveWindowModel } from '../../features/live-window/model';
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view';
import { loadChatUi } from '@renderer/lib/chat/chat-transcript';

let root: Root | null = null, host: HTMLDivElement | null = null;
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null; });
// CDP takes top-page coordinates; Vitest renders this test in an iframe.
const topPage = (x: number, y: number) => {
  for (let frameWindow: Window = window; frameWindow.frameElement; frameWindow = frameWindow.parent) {
    const frame = frameWindow.frameElement as HTMLElement, outer = frame.getBoundingClientRect(), factor = outer.width / frame.offsetWidth;
    x = outer.left + (frame.clientLeft + x) * factor; y = outer.top + (frame.clientTop + y) * factor;
  }
  return { x, y };
};
const mouse = async (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x: number, y: number) =>
  cdp().send('Input.dispatchMouseEvent', { type, ...topPage(x, y), button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
  await mouse('mouseMoved', from.x, from.y); await mouse('mousePressed', from.x, from.y);
  for (let step = 1; step <= 4; step++) await mouse('mouseMoved', from.x + dx * step / 4, from.y + dy * step / 4);
  await mouse('mouseReleased', from.x + dx, from.y + dy);
};

it('keeps the small window read-only, resizes it proportionally from its corners, moves it from anywhere else and opens the source in the sidebar', async () => {
  await page.viewport(1440, 960);
  const model = new LiveWindowModel('desktop');
  const context = { conversationId: 'chat', deviceId: 'device', sessionId: 'session', agentId: 'agent', privateAgentChat: true, shown: true };
  const source = { ...context, id: 'screen', kind: 'computer' as const, title: 'Actual portrait window', size: { width: 723, height: 960 }, status: 'operating' as const };
  model.activate(context); model.observe(context, [source]);
  const input = vi.fn(), openTab = vi.fn();
  function Harness() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
    return <DesktopLiveWindow source={{ ...source, picture: <button style={{ width: '100%', height: '100%' }} onClick={input}>Picture</button> }}
      state={snapshot.presentation!} dispatch={action => model.dispatch(action)} openTab={openTab} />;
  }
  host = document.createElement('div'); host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  document.body.append(host); root = createRoot(host); root.render(<Harness />);
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window-picture]')?.getBoundingClientRect().width ?? 0).toBeGreaterThan(0));
  const picture = () => host!.querySelector<HTMLElement>('[data-live-window-picture]')!;
  const window = () => host!.querySelector<HTMLElement>('[data-live-window]')!.getBoundingClientRect();
  // Chromium lays out fractional CSS pixels on a 1/64 px grid. Reject a visible distortion, not that rounding.
  const proportional = () => {
    const box = picture().getBoundingClientRect();
    expect(Math.abs(box.width - box.height * 723 / 960)).toBeLessThan(1 / 32);
  };
  proportional();
  // A tall picture opens inside the same 240×195 box as any other source.
  expect(picture().getBoundingClientRect().height).toBe(195);
  expect(host.querySelector('button[aria-label="Enlarge"],button[aria-label="放大"]')).toBeNull();
  const sidebar = host.querySelector<HTMLButtonElement>('button[aria-label="Open in sidebar"],button[aria-label="在侧边栏打开"]')!;
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  expect(getComputedStyle(sidebar).opacity).toBe('0');
  await page.elementLocator(host.querySelector('[data-live-window]')!).hover();
  expect(getComputedStyle(sidebar).opacity).toBe('1');
  // The button stays clear of the corner that resizes the window.
  const corner = host.querySelector('[data-live-window-resize="top-right"]')!.getBoundingClientRect(), button = sidebar.getBoundingClientRect();
  expect(button.right <= corner.left || button.top >= corner.bottom || button.right <= corner.right - 8).toBe(true);
  // A click on the picture does not reach the source.
  const at = window();
  await mouse('mouseMoved', at.left + 80, at.top + 150); await mouse('mousePressed', at.left + 80, at.top + 150); await mouse('mouseReleased', at.left + 80, at.top + 150);
  expect(input).not.toHaveBeenCalled();
  await page.elementLocator(sidebar).click();
  expect(openTab).toHaveBeenCalledTimes(1);
  expect(model.getSnapshot().presentation?.mode).toBe('floating');

  // A small first pull grows the default window a little; it does not jump to the minimum width.
  const opened = window();
  await drag({ x: opened.left + 3, y: opened.top + 3 }, -8, -8);
  await vi.waitFor(() => expect(window().width).toBeGreaterThan(opened.width));
  expect(window().width).toBeLessThan(opened.width + 12);
  // Top-left corner: grows up and left, the bottom-right corner stays where it was.
  const before = window();
  await drag({ x: before.left + 3, y: before.top + 3 }, -120, -40);
  await vi.waitFor(() => expect(window().width).toBeGreaterThan(before.width + 100));
  proportional();
  expect(Math.abs(window().right - before.right)).toBeLessThan(1);
  expect(Math.abs(window().bottom - before.bottom)).toBeLessThan(1);
  // Far past the minimum: it stops at its smallest size, still proportional.
  const grown = window();
  await drag({ x: grown.right - 3, y: grown.bottom - 3 }, -600, -600);
  await vi.waitFor(() => expect(window().width).toBe(120));
  proportional();
  // Far past the room: it stops inside the conversation, above the composer.
  const shrunk = window();
  await drag({ x: shrunk.left + 3, y: shrunk.top + 3 }, -2000, -2000);
  await vi.waitFor(() => expect(window().height).toBeGreaterThan(600));
  proportional();
  expect(window().top).toBeGreaterThanOrEqual(host.getBoundingClientRect().top + 15);
  expect(window().left).toBeGreaterThanOrEqual(host.getBoundingClientRect().left + 15);
  // Dragging the middle of the picture moves the window without resizing it.
  const placed = window();
  await drag({ x: placed.left + placed.width / 2, y: placed.top + placed.height / 2 }, 30, 20);
  await vi.waitFor(() => expect(window().left).toBeGreaterThan(placed.left + 1));
  expect(window().width).toBe(placed.width);
  expect(input).not.toHaveBeenCalled();
});

it('keeps top Browser and Computer tabs in the small picture', async () => {
  await page.viewport(1440, 960);
  const model = new LiveWindowModel('desktop');
  const context = { conversationId: 'chat', deviceId: 'device', sessionId: 'session', agentId: 'agent', privateAgentChat: true, shown: true };
  const sources = [
    { ...context, id: 'web', kind: 'browser' as const, title: 'Actual page title', size: { width: 1280, height: 900 }, status: 'operating' as const },
    { ...context, id: 'computer', kind: 'computer' as const, title: 'Computer Use', size: { width: 723, height: 960 }, status: 'operating' as const },
  ];
  model.activate(context); model.observe(context, sources);
  function Harness() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
    return <DesktopLiveWindow source={{ ...snapshot.source!, picture: <div>Picture</div> }} sources={snapshot.sources}
      state={snapshot.presentation!} dispatch={action => model.dispatch(action)} />;
  }
  host = document.createElement('div'); host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  document.body.append(host); root = createRoot(host); root.render(<Harness />);
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window-picture]')).not.toBeNull());
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map(tab => tab.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/^(Browser|浏览器)$/), expect.stringMatching(/^(Computer|电脑)$/)]));
  for (const tab of tabs) {
    await page.elementLocator(tab).click();
    await vi.waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    const box = host.querySelector('[data-live-window-picture]')!.getBoundingClientRect(), size = model.getSnapshot().source!.size!;
    expect(Math.abs(box.width - box.height * size.width / size.height)).toBeLessThan(1 / 32);
  }
});

it('measures the shared composer inside the full-height composer region', async () => {
  await page.viewport(1440, 960);
  const { createChatContext, createChatState } = await loadChatUi();
  const context = createChatContext({ locale: () => 'en-US' });
  const chat = createChatState(context);
  const source = { id: 'web', kind: 'browser' as const, deviceId: 'device', sessionId: 'task', agentId: 'agent',
    title: 'Page', size: { width: 1280, height: 900 }, status: 'operating' as const };
  const model = new LiveWindowModel('desktop');
  model.activate({ conversationId: 'chat', deviceId: 'device', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true });
  model.observe(model.getSnapshot().context!, [source]);
  host = document.createElement('div'); host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  document.body.append(host); root = createRoot(host);
  try {
    root.render(<div data-live-window-conversation style={{ position: 'relative', height: '100%' }}>
      <div data-region="composer" style={{ position: 'relative', height: '100%' }}>
        <AgentConversationView context={context} state={chat} composerPlacement="bottom" style={{ position: 'absolute', inset: 0 }}
          composerContent={<div style={{ height: 118 }}><textarea aria-label="Reply" /></div>} />
      </div>
      <DesktopLiveWindow source={{ ...source, picture: <div /> }} state={model.getSnapshot().presentation!} dispatch={action => model.dispatch(action)} />
    </div>);
    await vi.waitFor(() => {
      const composer = host!.querySelector('[data-chat-composer-placement="bottom"]')?.getBoundingClientRect();
      expect(composer?.height ?? 0).toBeGreaterThanOrEqual(118);
      const picture = host!.querySelector('[data-live-window="floating"]')?.getBoundingClientRect();
      expect(picture?.width ?? 0).toBe(240);
      expect(picture!.bottom).toBeLessThanOrEqual(composer!.top - 15);
    });
  } finally {
    root.unmount(); root = null; chat.dispose(); context.dispose();
  }
});
