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
it('only reveals desktop controls on hover, keeps the full portrait source, and requires its enlarge button', async () => {
  await page.viewport(1440, 960);
  const model = new LiveWindowModel('desktop');
  const context = { conversationId: 'chat', deviceId: 'device', sessionId: 'session', agentId: 'agent', privateAgentChat: true, shown: true };
  const source = { ...context, id: 'screen', kind: 'computer' as const, title: 'Actual portrait window', size: { width: 723, height: 960 }, status: 'operating' as const };
  model.activate(context); model.observe(context, [source]);
  const input = vi.fn();
  function Harness() {
    const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
    return <DesktopLiveWindow source={{ ...source, picture: <button style={{ width: '100%', height: '100%' }} onClick={input}>Picture</button> }} state={snapshot.presentation!} dispatch={action => model.dispatch(action)} />;
  }
  host = document.createElement('div'); host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  document.body.append(host); root = createRoot(host); root.render(<Harness />);
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window-picture]')?.getBoundingClientRect().width ?? 0).toBeGreaterThan(0));
  const picture = () => host!.querySelector<HTMLElement>('[data-live-window-picture]')!;
  // Chromium lays out fractional CSS pixels on a 1/64 px grid. Reject a visible distortion, not that rounding.
  const proportional = () => {
    const box = picture().getBoundingClientRect();
    expect(Math.abs(box.width - box.height * 723 / 960)).toBeLessThan(1 / 32);
  };
  proportional();
  const small = host.querySelector<HTMLElement>('[data-live-window="floating"]')!;
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  const enlarge = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge"],button[aria-label="放大"]')!;
  expect(getComputedStyle(enlarge.parentElement!).visibility).toBe('hidden');
  await page.elementLocator(small).hover();
  expect(getComputedStyle(enlarge.parentElement!).visibility).toBe('visible');
  await page.elementLocator(picture()).click({ position: { x: 10, y: 10 }, force: true });
  expect(input).not.toHaveBeenCalled(); expect(model.getSnapshot().presentation?.mode).toBe('floating');
  await page.elementLocator(enlarge).click();
  await vi.waitFor(() => expect(model.getSnapshot().presentation?.mode).toBe('enlarged'));
  proportional();
  await page.elementLocator(host.querySelector<HTMLButtonElement>('button:not([aria-label])')!).click();
  expect(input).toHaveBeenCalledTimes(1);
  model.dispatch({ type: 'composer-focus' });
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window="floating"]')).not.toBeNull());
  proportional();
});

it('keeps top Browser and Computer tabs in the small and enlarged picture', async () => {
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
  model.dispatch({ type: 'enlarge' });
  await vi.waitFor(() => expect(host!.querySelectorAll('[role="tab"]')).toHaveLength(2));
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

it('repositions the floating picture when a composer is inserted and removed', async () => {
  await page.viewport(1440, 960);
  const model = new LiveWindowModel('desktop');
  const context = { conversationId: 'chat', deviceId: 'device', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  const source = { ...context, id: 'web', kind: 'browser' as const, title: 'Page', size: { width: 1280, height: 900 }, status: 'operating' as const };
  model.activate(context);
  model.observe(context, [source]);
  host = document.createElement('div');
  host.className = 'gugu-skin emlight';
  host.style.cssText = 'position:relative;width:1000px;height:800px';
  document.body.append(host);
  root = createRoot(host);
  root.render(<div data-live-window-conversation style={{ position: 'relative', height: '100%' }}>
    <div data-composer-fixture />
    <DesktopLiveWindow source={{ ...source, picture: <div /> }} state={model.getSnapshot().presentation!} dispatch={action => model.dispatch(action)} />
  </div>);
  const picture = () => host!.querySelector('[data-live-window="floating"]')?.getBoundingClientRect();
  await vi.waitFor(() => expect(picture()?.width).toBe(240));
  const initialBottom = picture()!.bottom;
  const composer = document.createElement('div');
  composer.setAttribute('data-chat-composer-placement', 'bottom');
  composer.style.cssText = 'position:absolute;left:0;top:440px;width:600px;height:56px';
  host.querySelector('[data-composer-fixture]')!.append(composer);

  await vi.waitFor(() => expect(picture()?.bottom).toBeCloseTo(composer.getBoundingClientRect().top - 16));
  composer.remove();
  await vi.waitFor(() => expect(picture()?.bottom).toBeCloseTo(initialBottom));
});
