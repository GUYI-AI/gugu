import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { browserPageEventChannel, type BrowserPageEventType } from '@shared/events/browserEvents';
import { BrowserPageSurface } from '@renderer/features/browser/browser-page-surface';
import { StandaloneBrowserPane } from '@renderer/features/browser/browser-pane';
import { browserSessionStore } from '@renderer/features/browser/browser-session-store';
import { AppPage } from '@renderer/features/apps/app-view-layer';
import { appViewStore, residentPageKey, residentPlace } from '@renderer/features/apps/app-view-store';
import type { ExtensionSurfaceMetrics } from '@shared/extensions/bridge-protocol';
import { Sheet } from '@/components/ui/Sheet';
import { Popover } from '@/components/ui/Popover';
import '@/styles/tokens.css';
import '@renderer/index.css';

// The page in a browser tab is a native view drawn above the UI; whatever the UI lays over it (start page, load error)
// only stays visible while the placeholder reports `occluded`. These guard the two ways it used to slip out:
// the start page stepping aside for the tab's own about:blank load, and occlusion only being re-sampled on a timer
// (now: only when the page changes, @@@occlusion-watch).

const ipc = vi.hoisted(() => {
  const listeners = new Map<unknown, Set<(payload: unknown) => void>>();
  const browser: Record<string, ReturnType<typeof vi.fn>> = {};
  const proxy = new Proxy(browser, { get: (target, key: string) => (target[key] ??= vi.fn(async () => undefined)) });
  const extensions = {
    list: vi.fn(async () => ({ success: true, data: { extensions: [], invalid: [] } })),
    activate: vi.fn(async () => ({ success: true, data: { partition: 'app-cover', entryUrl: 'about:blank' } })),
    bindSurface: vi.fn(async () => ({ success: true })),
    reportLayout: vi.fn(async (_metrics: ExtensionSurfaceMetrics & { webContentsId: number }) => ({ success: true })),
    // The page itself: a view the main process places over its box (app-page-element).
    mountPage: vi.fn(async () => ({ success: true, webContentsId: 654 })),
    layoutPage: vi.fn(async (_args: { pageId: string; mode: string }) => undefined),
    snapshotPage: vi.fn(async () => ({ dataUrl: null })),
    pageCommand: vi.fn(async () => undefined),
    setPageZoom: vi.fn(async () => undefined),
    releasePage: vi.fn(async () => undefined),
  };
  const rpc = new Proxy({ browser: proxy, extensions }, { get: (target, key: string) => (
    key === 'browser' || key === 'extensions' ? target[key] : new Proxy({}, { get: () => vi.fn(async () => undefined) })
  ) });
  return { listeners, browser: proxy, extensions, rpc };
});
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/ipc')>(),
  rpcOn: () => ipc.rpc,
  events: {
    on: (channel: unknown, listener: (payload: unknown) => void) => {
      const set = ipc.listeners.get(channel) ?? new Set();
      ipc.listeners.set(channel, set);
      set.add(listener);
      return () => set.delete(listener);
    },
    emit: () => {},
  },
  rpc: ipc.rpc,
}));

const blank = { url: 'about:blank', title: '', canGoBack: false, canGoForward: false };
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zUkAAAAASUVORK5CYII=';
let harness: ReturnType<typeof createReactHarness>;

beforeEach(async () => {
  await page.viewport(900, 700);
  ipc.listeners.clear();
  vi.clearAllMocks();
  ipc.browser.registerSession.mockResolvedValue({ success: true });
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: false, state: blank });
  ipc.browser.layoutPage.mockResolvedValue(true);
  ipc.browser.snapshotPage.mockResolvedValue({ dataUrl: image });
  ipc.browser.releasePage.mockResolvedValue(true);
  harness = createReactHarness();
});
afterEach(() => harness.cleanup());

const modes = () => ipc.browser.layoutPage.mock.calls.map(([args]) => (args as { mode: string }).mode);
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

// Sample at the first frame after the actual removal, even if the keyboard command returns later.
// A closing popup can already be out of the hit test while its exit transition keeps it mounted.
async function modeAfterRemoval(cover: Element) {
  await new Promise<void>((resolve) => {
    const watch = new MutationObserver(() => {
      if (cover.isConnected) return;
      watch.disconnect();
      resolve();
    });
    watch.observe(document.body, { childList: true, subtree: true });
  });
  await nextFrame();
  return modes().at(-1);
}

// Thirty scroll frames can span more than three 250 ms busy windows on a loaded runner.
const lookBudget = (startedAt: number) => Math.ceil((performance.now() - startedAt) / 250) + 1;

async function emitPage(browserId: string, type: BrowserPageEventType, detail: Record<string, unknown> = {}) {
  await act(async () => {
    for (const listener of ipc.listeners.get(browserPageEventChannel) ?? []) listener({ browserId, type, detail, state: blank });
  });
}

it('keeps the start page over a new tab while the tab loads its own blank page', async () => {
  const session = browserSessionStore.createSession({ projectId: 'chat', workspaceId: 'start-cover', sessionId: '', initialUrl: 'about:blank' });
  await harness.render(<div style={{ position: 'fixed', inset: 0 }}><StandaloneBrowserPane browserId={session.browserId} visible /></div>);
  await until('the page is mounted under the start page', () => ipc.browser.mountPage.mock.calls.length > 0 && modes().includes('occluded'));
  const placeholder = harness.container.querySelector<HTMLElement>('[data-browser-page]')!;
  const layer = placeholder.parentElement!;
  const covers = () => [...layer.children].filter((child) => child !== placeholder && child.classList.contains('absolute'));
  expect(covers()).toHaveLength(1);
  const removed: Node[] = [];
  const watch = new MutationObserver((records) => { for (const record of records) removed.push(...record.removedNodes); });
  watch.observe(layer, { childList: true });
  ipc.browser.layoutPage.mockClear();

  // What the main process reports for a new tab: its first navigation is to about:blank.
  await emitPage(session.browserId, 'did-start-loading');
  for (let i = 0; i < 3; i++) await nextFrame();
  await emitPage(session.browserId, 'did-navigate', { url: 'about:blank' });
  await emitPage(session.browserId, 'dom-ready');
  await emitPage(session.browserId, 'did-stop-loading');
  for (let i = 0; i < 3; i++) await nextFrame();

  watch.disconnect();
  expect(removed, 'the start page left the screen during the blank load').toEqual([]);
  expect(covers()).toHaveLength(1);
  expect(modes()).not.toContain('shown');
});

it('re-checks occlusion as soon as a cover in the page layer is removed, with no timer', async () => {
  const timers = vi.spyOn(window, 'setInterval');
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  const layer = (covered: boolean) => <div style={{ position: 'fixed', inset: 0 }}>
    <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
    <BrowserPageSurface browserId="cover-recheck" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    {covered && <div className="absolute" style={{ position: 'absolute', inset: 0, background: '#fff' }}>start page</div>}
  </div>;
  await harness.render(layer(true));
  await until('the covered page is reported occluded', () => modes().includes('occluded'));
  ipc.browser.layoutPage.mockClear();

  await harness.render(layer(false));
  await nextFrame();
  expect(modes()).toEqual(['shown']);
  expect(timers).not.toHaveBeenCalled();
});

it('does not hit-test a page on screen while nothing changes', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<div style={{ position: 'fixed', inset: 0 }}>
    <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
    <BrowserPageSurface browserId="idle" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
  </div>);
  await until('the page is shown', () => modes().includes('shown'));
  for (let i = 0; i < 3; i++) await nextFrame();
  const hits = vi.spyOn(document, 'elementsFromPoint');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(hits).not.toHaveBeenCalled();

  // A chat scrolling beside the page (an agent streaming; off the page, not over it): at most the watcher's rate-limited
  // looks, ❌ one hit test per scroll.
  const chat = document.createElement('div');
  chat.style.cssText = 'position:fixed;left:-60px;top:0;width:50px;height:50px;overflow:auto';
  chat.innerHTML = '<div style="height:5000px"></div>';
  document.body.append(chat);
  await nextFrame();
  await new Promise((resolve) => setTimeout(resolve, 300));
  hits.mockClear();
  const startedAt = performance.now();
  for (let i = 1; i <= 30; i++) {
    chat.scrollTop = i * 10;
    await nextFrame();
  }
  expect(hits.mock.calls.length).toBeLessThanOrEqual(lookBudget(startedAt) * 24);
  chat.remove();

  // A menu hung on body is looked at in the next frame.
  const menu = document.createElement('div');
  menu.style.cssText = 'position:fixed;inset:100px;background:#000';
  document.body.append(menu);
  await nextFrame();
  await until('the menu over the page is reported', () => modes().at(-1) === 'occluded');
  menu.remove();
  await until('the page shows again', () => modes().at(-1) === 'shown');

  // A menu closing inside a portal container that stays: the page comes back in the next frames, not after a busy wait.
  const portal = document.createElement('div');
  document.body.append(portal);
  const nested = document.createElement('div');
  nested.innerHTML = '<div><div data-slot="dropdown-menu-content" style="position:fixed;inset:100px;background:#000"></div></div>';
  portal.append(nested);
  await until('the nested menu over the page is reported', () => modes().at(-1) === 'occluded');
  const menuLayer = nested.firstElementChild!;
  const restored = modeAfterRemoval(menuLayer);
  menuLayer.remove();
  expect(await restored).toBe('shown');
  portal.remove();
});

// The chat measures each streamed block in a hidden box kept on body: a child put in and taken out every frame is a
// stream of changes (one look per busy window), ❌ an urgent look per frame.
it('looks at most once per busy window while a hidden box under body is written every frame', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<div style={{ position: 'fixed', inset: 0 }}>
    <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
    <BrowserPageSurface browserId="measure" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
  </div>);
  await until('the page is shown', () => modes().includes('shown'));
  const measure = document.createElement('div');
  measure.style.cssText = 'position:absolute;top:0;left:-99999px;visibility:hidden;pointer-events:none';
  document.body.append(measure);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const hits = vi.spyOn(document, 'elementsFromPoint');
  const startedAt = performance.now();
  while (performance.now() - startedAt < 200) {
    const block = measure.appendChild(document.createElement('div'));
    block.textContent = 'streamed';
    block.remove();
    await nextFrame();
  }
  expect(hits.mock.calls.length).toBeLessThanOrEqual(24);
  measure.remove();
});

// The desktop overlay wrappers mark their popup, so it going away is looked at in the next frame — ❌ a close waiting
// out the busy window its own open started (Esc on the device recovery popover: 217 ms).
it('gives the page back in the next frames when a desktop popover closes on Escape', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div style={{ position: 'fixed', left: 0, top: 100, width: 600, height: 500 }}>
      <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
      <BrowserPageSurface browserId="popover" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    </div>
    <Popover.Root defaultOpen>
      <Popover.Trigger style={{ position: 'fixed', left: 100, top: 40, height: 30 }}>open</Popover.Trigger>
      {/* Keep the portal inside a stable container so removing a direct child of body cannot wake the watcher. */}
      <Popover.Portal container={harness.container}><Popover.Positioner side="bottom" sideOffset={6}>
        <Popover.Popup style={{ width: 200, height: 160, background: '#000' }}>menu</Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>
  </>);
  await until('the popover over the page is reported', () => modes().at(-1) === 'occluded');
  const popup = document.querySelector('[data-slot="popover-popup"]')!;
  expect(popup).not.toBeNull();
  const restored = modeAfterRemoval(popup);
  await userEvent.keyboard('{Escape}');
  expect(await restored).toBe('shown');
});

// An App page opened in a Sheet is drawn in its own layer above the Sheet's shell and backdrop: those overlay popups only
// wake a look, the hit test says they lie under the page. A menu opened over it does cover it.
it('keeps a page shown over the Sheet it opens in, and hides it under a menu opened above', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div data-slot="dialog-backdrop" style={{ position: 'fixed', inset: 0, zIndex: 10, background: 'rgba(0,0,0,0.3)' }} />
    <div data-slot="dialog-popup" style={{ position: 'fixed', left: 50, top: 50, width: 700, height: 550, zIndex: 11, background: '#fff' }} />
    <div style={{ position: 'fixed', left: 100, top: 100, width: 600, height: 400, zIndex: 12 }}>
      <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
      <BrowserPageSurface browserId="in-sheet" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    </div>
  </>);
  await until('the page in the Sheet is shown', () => modes().at(-1) === 'shown');
  for (let i = 0; i < 3; i++) await nextFrame();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(modes().at(-1)).toBe('shown');

  const menu = document.createElement('div');
  menu.setAttribute('data-slot', 'popover-popup');
  menu.style.cssText = 'position:fixed;left:150px;top:150px;width:200px;height:160px;z-index:20;background:#000';
  document.body.append(menu);
  await until('the menu over the page is reported', () => modes().at(-1) === 'occluded');
  menu.remove();
  await until('the page shows again', () => modes().at(-1) === 'shown');
});

it('looks again when a hover paints an overlay over the page with no DOM change', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <style>{'.hover-trigger { position: fixed; left: 0; top: 0; width: 40px; height: 40px } .hover-pop { display: none; position: fixed; left: 100px; top: 160px; width: 200px; height: 200px; background: #000; z-index: 10 } .hover-trigger:hover + .hover-pop { display: block } [data-browser-page] { width: 100%; height: 100%; }'}</style>
    <div className="hover-trigger" />
    <div className="hover-pop" />
    <div style={{ position: 'fixed', left: 0, top: 60, right: 0, bottom: 0 }}>
      <BrowserPageSurface browserId="hover" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    </div>
  </>);
  await until('the page is shown', () => modes().at(-1) === 'shown');
  for (let i = 0; i < 3; i++) await nextFrame();
  await userEvent.hover(harness.container.querySelector('.hover-trigger')!);
  await until('the hovered overlay over the page is reported', () => modes().at(-1) === 'occluded');
});

it('reports a page that scrolls under an overlay already open as occluded in its first report', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div data-slot="popover-content" style={{ position: 'fixed', left: 0, top: 0, width: 300, height: 200, background: '#000', zIndex: 10 }} />
    <div data-testid="scroller" style={{ position: 'fixed', left: 0, top: 0, width: 400, height: 500, overflow: 'auto' }}>
      <div style={{ height: 300 }} />
      <div style={{ height: 200 }}>
        <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
        <BrowserPageSurface browserId="scroll-under" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
      </div>
      <div style={{ height: 1000 }} />
    </div>
  </>);
  await until('the page is shown beside the overlay', () => modes().at(-1) === 'shown');
  // Right after a look (within a frame of it), not after the busy interval has passed.
  const scroller = harness.container.querySelector<HTMLElement>('[data-testid="scroller"]')!;
  const sent = ipc.browser.layoutPage.mock.calls.length;
  scroller.scrollTop = 10;
  await until('the page at its new place is reported', () => ipc.browser.layoutPage.mock.calls.length > sent);
  ipc.browser.layoutPage.mockClear();
  scroller.scrollTop = 250;
  await until('the scrolled page is reported', () => modes().length > 0);
  expect(modes()[0]).toBe('occluded');
});

// @@@scroll-look: a scroll that moves the page with nothing marked around it costs no hit test of its own — at most the
// watcher's one look per busy window (❌ 24 points per scroll: #5644 A/B, renderer main thread 149 → 319 ms/s).
it('does not hit-test a page per scroll while a scroll moves it with nothing over it', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(
    <div data-testid="scroller" style={{ position: 'fixed', left: 0, top: 0, width: 400, height: 500, overflow: 'auto' }}>
      <div style={{ height: 100 }} />
      <div style={{ height: 200 }}>
        <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
        <BrowserPageSurface browserId="travel" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
      </div>
      <div style={{ height: 2000 }} />
    </div>);
  await until('the page is shown', () => modes().at(-1) === 'shown');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const scroller = harness.container.querySelector<HTMLElement>('[data-testid="scroller"]')!;
  const hits = vi.spyOn(document, 'elementsFromPoint');
  const startedAt = performance.now();
  for (let i = 1; i <= 30; i++) {
    scroller.scrollTop = i * 2;
    await nextFrame();
  }
  expect(hits.mock.calls.length).toBeLessThanOrEqual(lookBudget(startedAt) * 24);
  expect(modes().at(-1)).toBe('shown');
});

// The page holds still; a scroll beside it carries a marked overlay over it (#5644 A/B scrollCover: reported 215 ms
// later, while the busy window the scroll's first frame opened ran out). The scroll that brings it over looks at once.
it('reports a still page occluded in the frame a scroll carries a marked overlay over it', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div style={{ position: 'fixed', left: 0, top: 100, width: 600, height: 500 }}>
      <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
      <BrowserPageSurface browserId="still" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    </div>
    <div data-testid="carrier" style={{ position: 'fixed', left: 0, top: 0, width: 600, height: 700, overflow: 'hidden', pointerEvents: 'none', zIndex: 5 }}>
      <div style={{ height: 700 }} />
      <div data-occludes-browser-page="" data-testid="carried" style={{ height: 200, background: '#000', pointerEvents: 'auto' }} />
      <div style={{ height: 2000 }} />
    </div>
  </>);
  await until('the page is shown', () => modes().at(-1) === 'shown');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const carrier = harness.container.querySelector<HTMLElement>('[data-testid="carrier"]')!;
  const carried = harness.container.querySelector<HTMLElement>('[data-testid="carried"]')!;
  let over = false;
  for (let i = 1; i <= 20 && !over; i++) {
    carrier.scrollTop = i * 20;
    over = carried.getBoundingClientRect().top < 600;
    await nextFrame();
  }
  expect(over).toBe(true);
  expect(modes().at(-1)).toBe('occluded');
});

// A Sheet's own backdrop (marked: it wakes a look) lies under the App page it holds, over the whole window: a scroll
// beside the page asks one point whether it is over the page, ❌ 24 per scroll (#5644 review: 48 → 1,032 point queries
// in 40 unrelated scrolls).
it('does not hit-test a page per scroll beside it while its own Sheet backdrop lies under it', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div data-slot="dialog-backdrop" style={{ position: 'fixed', inset: 0, zIndex: 1, background: 'rgba(0,0,0,0.3)' }} />
    <div style={{ position: 'fixed', left: 100, top: 100, width: 600, height: 400, zIndex: 2 }}>
      <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
      <BrowserPageSurface browserId="over-backdrop" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    </div>
    <div data-testid="beside" style={{ position: 'fixed', left: 720, top: 100, width: 50, height: 50, overflow: 'auto', zIndex: 2 }}>
      <div style={{ height: 5000 }} />
    </div>
  </>);
  await until('the page over the backdrop is shown', () => modes().at(-1) === 'shown');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const beside = harness.container.querySelector<HTMLElement>('[data-testid="beside"]')!;
  const hits = vi.spyOn(document, 'elementsFromPoint');
  const startedAt = performance.now();
  for (let i = 1; i <= 30; i++) {
    beside.scrollTop = i * 10;
    await nextFrame();
  }
  expect(hits.mock.calls.length).toBeLessThanOrEqual(lookBudget(startedAt) * 24 + 30);
  expect(modes().at(-1)).toBe('shown');
});

// A marked overlay that first only grazes the page (no point a look samples) and then scrolls over it is looked at on
// that scroll: nothing about the page is remembered between scrolls.
it('reports a still page occluded in the frame a grazing marked overlay scrolls over it', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div style={{ position: 'fixed', left: 0, top: 100, width: 600, height: 500 }}>
      <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
      <BrowserPageSurface browserId="graze" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
    </div>
    <div data-testid="carrier" style={{ position: 'fixed', left: 0, top: 0, width: 600, height: 700, overflow: 'hidden', pointerEvents: 'none', zIndex: 5 }}>
      <div style={{ height: 700 }} />
      <div data-slot="popover-popup" style={{ height: 200, background: '#000', pointerEvents: 'auto' }} />
      <div style={{ height: 2000 }} />
    </div>
  </>);
  await until('the page is shown', () => modes().at(-1) === 'shown');
  const carrier = harness.container.querySelector<HTMLElement>('[data-testid="carrier"]')!;
  // Its top edge 2 px into the page's bottom: under the inset every sampled point keeps from the page's edges.
  carrier.scrollTop = 102;
  for (let i = 0; i < 3; i++) await nextFrame();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(modes().at(-1)).toBe('shown');
  carrier.scrollTop = 152;
  await nextFrame();
  expect(modes().at(-1)).toBe('occluded');
});

// Known limit: a marked element drawn under the page whose unmarked child is raised over it (away from the one point
// asked) is taken for under the page; the child is an unmarked overlay like any other, looked at by the watcher at most
// one busy window late. Not in the product: Base UI's backdrop and popup are siblings, and a Sheet's shell holds the page.
it('covers a page scrolled under the raised unmarked child of a marked element under it at most a busy window late', async () => {
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<>
    <div data-slot="dialog-backdrop" style={{ position: 'absolute', left: 0, top: 0, width: 900, height: 700 }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: 120, height: 120, zIndex: 10, background: '#000' }} />
    </div>
    <div data-testid="scroller" style={{ position: 'fixed', left: 0, top: 0, width: 600, height: 600, overflow: 'auto', zIndex: 2 }}>
      <div style={{ height: 300 }} />
      <div style={{ height: 300 }}>
        <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
        <BrowserPageSurface browserId="raised-child" partition="persist:test" initialUrl="about:blank" visible onHandle={() => {}} />
      </div>
      <div style={{ height: 2000 }} />
    </div>
  </>);
  await until('the page is shown', () => modes().at(-1) === 'shown');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const scroller = harness.container.querySelector<HTMLElement>('[data-testid="scroller"]')!;
  for (let i = 1; i <= 15; i++) {
    scroller.scrollTop = i * 20;
    await nextFrame();
  }
  const underAt = performance.now();
  await until('the page under the raised child is reported', () => modes().at(-1) === 'occluded');
  expect(performance.now() - underAt).toBeLessThan(250 + 60);
});

it('keeps a page its own start page covers occluded even on a frame where hit testing cannot see the cover', async () => {
  // A side panel sliding in: on its first frame the start page is not yet hit-testable (here: pointer-events none),
  // so sampling alone reads the page as uncovered and the native view would show over the start page.
  ipc.browser.mountPage.mockResolvedValue({ success: true, reused: false, ready: true, state: blank });
  await harness.render(<div style={{ position: 'fixed', inset: 0 }}>
    <style>{'[data-browser-page] { width: 100%; height: 100%; }'}</style>
    <BrowserPageSurface browserId="cover-prop" partition="persist:test" initialUrl="about:blank" visible covered onHandle={() => {}} />
    <div className="absolute" style={{ position: 'absolute', inset: 0, background: '#fff', pointerEvents: 'none' }}>start page</div>
  </div>);
  await until('the covered page is reported occluded', () => modes().includes('occluded'));
  expect(modes()).not.toContain('shown');
});

it('reports a portalled App guest covered by its raised Sheet on the first scroll frames', async () => {
  const kind = 'app-cover.main';
  const place = { chatId: 'chat', tabId: 'app-cover-tab' };
  const layer = { current: harness.container };
  // As in the workspace, the App's resident layer is a sibling of the Sheet portal.
  Object.assign(layer.current.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  await harness.render(<>
    <Sheet onClose={() => {}} desktopWidth="520px" desktopHeight="390px" zIndex={5000} testId="app-cover-sheet">
      <div data-page-modal="app-cover">
        <div data-testid="app-cover-scroll" style={{ position: 'absolute', inset: 0, overflow: 'auto' }}>
          <div style={{ position: 'relative', height: 900 }}>
            <div data-testid="app-cover-claim" style={{ position: 'absolute', left: 105, top: 130, width: 270, height: 140 }} />
          </div>
        </div>
      </div>
    </Sheet>
    <AppPage extensionId="app-cover" kind={kind} pageKey={residentPageKey(kind, residentPlace(place))} layerRef={layer} />
  </>);
  const popup = document.querySelector<HTMLElement>('[data-testid="app-cover-sheet"]')!;
  const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-backdrop"]')!;
  const viewport = popup.closest<HTMLElement>('[data-slot="dialog-viewport"]')!;
  const scroller = popup.querySelector<HTMLElement>('[data-testid="app-cover-scroll"]')!;
  const claim = popup.querySelector<HTMLElement>('[data-testid="app-cover-claim"]')!;
  try {
    act(() => { appViewStore.claim(kind, { ...place, element: claim }); });
    await until('the resident App guest mounts', () => !!layer.current.querySelector('[data-app-page]'));
    const guest = layer.current.querySelector<HTMLElement>('[data-app-page]')!;
    await act(async () => {
      guest.dispatchEvent(new Event('dom-ready'));
      guest.dispatchEvent(Object.assign(new Event('ipc-message'), { channel: 'gugu-page-painted' }));
    });
    const reports = () => ipc.extensions.reportLayout.mock.calls.map(([metrics]) => metrics);
    // Let the initial resize-follow finish; prime the watcher while the guest is still in front of the backdrop.
    const frames = async (count: number) => { for (let i = 0; i < count; i++) await nextFrame(); };
    await frames(14);
    await until('the guest is visible before raising the Sheet', () => reports().at(-1)?.visible === true && reports().at(-1)?.occluded === false);
    expect(viewport.parentElement).toBe(backdrop.parentElement);
    expect(popup.contains(claim)).toBe(true);
    expect(popup.contains(guest)).toBe(false);
    const stackAtClaim = () => {
      const { x, y, width, height } = claim.getBoundingClientRect();
      return document.elementsFromPoint(x + width / 2, y + height / 2);
    };
    expect(stackAtClaim()).toContain(guest);
    expect(stackAtClaim().indexOf(guest)).toBeLessThan(stackAtClaim().indexOf(backdrop));
    const beforeY = reports().at(-1)?.y;
    if (beforeY === undefined) throw new Error('The visible App guest has no reported vertical position');
    ipc.extensions.reportLayout.mockClear();

    // Raise the existing Sheet (not a new overlay), then actually scroll its claim in the same turn.
    backdrop.style.zIndex = '5100';
    viewport.style.zIndex = '5100';
    scroller.scrollTop = 60;
    const stack = stackAtClaim();
    expect(stack.indexOf(claim)).toBeGreaterThanOrEqual(0);
    expect(stack.indexOf(backdrop)).toBeGreaterThan(stack.indexOf(claim));
    // Base UI may leave the covered guest on the hit stack or remove it from that stack entirely.
    expect(stack.indexOf(guest) < 0 || stack.indexOf(guest) > stack.indexOf(backdrop)).toBe(true);
    await frames(2);

    const atNewPlace = reports().filter(report => report.y === beforeY - 60);
    expect(atNewPlace.at(-1), 'report for the scrolled guest, within two frames').toMatchObject({ visible: true, occluded: true });
  } finally {
    act(() => appViewStore.forgetOpened(kind));
  }
});

// The App's page is a view drawn above the whole interface: only hiding it lets a Sheet raised over it cover it.
it('hides an App page’s view under a Sheet raised over it', async () => {
  const kind = 'app-raised.main';
  const place = { chatId: 'chat', tabId: 'app-raised-tab' };
  const layer = { current: harness.container };
  Object.assign(layer.current.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  const claim = document.createElement('div');
  // Inside the Sheet's popup, so nothing clips it: a clipped page is its picture anyway.
  Object.assign(claim.style, { position: 'fixed', left: '260px', top: '220px', width: '270px', height: '140px', zIndex: '1' });
  document.body.append(claim);
  // The page keeps its place in the tree as the Sheet comes: the same page before and after.
  const tree = (sheet: boolean) => <>
    <AppPage extensionId="app-cover" kind={kind} pageKey={residentPageKey(kind, residentPlace(place))} layerRef={layer} />
    {sheet ? <Sheet onClose={() => {}} desktopWidth="520px" desktopHeight="390px" zIndex={5000} testId="app-raised-sheet"><div /></Sheet> : null}
  </>;
  await harness.render(tree(false));
  const said = () => ipc.extensions.layoutPage.mock.calls.map(([args]) => args);
  try {
    act(() => { appViewStore.claim(kind, { ...place, element: claim }); });
    await until('the view is shown over its box', () => said().at(-1)?.mode === 'shown');
    const { pageId } = said().at(-1)!;
    await harness.render(tree(true));
    await until('the view gives way to the Sheet', () => said().at(-1)?.mode === 'occluded');
    expect(said().at(-1)!.pageId).toBe(pageId);
    expect(ipc.extensions.mountPage).toHaveBeenCalledOnce();
  } finally {
    act(() => appViewStore.forgetOpened(kind));
    claim.remove();
  }
});
