import { log } from '@main/lib/logger';
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { browserAnnotationScript, type BrowserAnnotationTarget } from '@shared/browser-annotation';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import type { SessionAppPageScreenTarget, SessionAppPageScreenFrame } from './server-session-browser';
import { acquireBrowserPage, type BrowserPageLease } from './browser-page-runtime';
import { browserWebContentsRegistry } from './browser-webcontents-registry';
import { agentBrowserStateOf } from './agent-browser-state';
import { heldTaskPage } from './held-task-page';
import { isExternalHttpUrl } from './browser-window-open';
import { nativePageKeyboard } from './native-page-input';
import { holdRemoteHand } from './page-remote-hand';
import { leavePage } from './page-leaving';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import { browserPageFeedback, browserFrameFeedback, type BrowserPageFeedback } from '@shared/browser-page-feedback';

function sendPointer(page: WebContents, params: Record<string, unknown>): void {
  const zoom = page.getZoomFactor();
  const types = { mouseMoved: 'mouseMove', mousePressed: 'mouseDown', mouseReleased: 'mouseUp', mouseWheel: 'mouseWheel' } as const;
  const type = types[params.type as keyof typeof types];
  if (!type) throw new Error('Unsupported page pointer input');
  // @@@wheel-sign - CDP and DOM wheel deltas are positive toward the page's end; Electron's mouseWheel event takes the
  // wheel's own direction (positive scrolls toward the start), so the sign flips here, where one becomes the other.
  page.sendInputEvent({ type, x: Math.round(Number(params.x) * zoom), y: Math.round(Number(params.y) * zoom),
    button: params.button === 'right' ? 'right' : params.button === 'middle' ? 'middle' : 'left', clickCount: Number(params.clickCount ?? 1),
    ...(type === 'mouseWheel' ? { deltaX: -Number(params.deltaX ?? 0), deltaY: -Number(params.deltaY ?? 0), canScroll: true } : {}) });
}

/** A person's existing desktop tab watched from their phone; its native layout and owner stay in place. */
class NativeSessionAppPageScreen extends EventEmitter implements SessionAppPageScreenTarget {
  readonly feedback: BrowserPageFeedback;
  private lease: BrowserPageLease | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private hand: ReturnType<typeof holdRemoteHand> | undefined;
  private readonly changed = () => this.emit('state');
  private readonly destroyed = () => this.emit('destroyed');

  constructor(private readonly page: WebContents) { super(); this.feedback = browserPageFeedback(page); }

  get surface(): WebContents { return this.page; }

  async startScreen(publish: (frame: SessionAppPageScreenFrame) => void): Promise<void> {
    // Not awaited: a stop that came in between would be undone by the generation taken after it.
    void this.stopScreen();
    const generation = ++this.generation;
    const lease = acquireBrowserPage(this.page);
    this.lease = lease;
    if (!lease) throw new Error('The task browser tab is unavailable');
    await lease.ready;
    if (generation !== this.generation) { lease.dispose(); return; }
    lease.setActive(true);
    this.page.once('destroyed', this.destroyed);
    this.page.on('did-start-loading', this.changed).on('did-stop-loading', this.changed).on('did-navigate', this.changed)
      .on('did-navigate-in-page', this.changed).on('page-title-updated', this.changed);
    let captureFailed = false;
    const capture = async () => {
      if (generation !== this.generation || this.page.isDestroyed()) return;
      try {
        const before = this.feedback.snapshot();
        const image = await lease.snapshot();
        const viewport = await this.page.executeJavaScript('({width:innerWidth,height:innerHeight})') as { width: number; height: number };
        const dimensions = image.getSize();
        const scale = Math.min(1, 1600 / Math.max(dimensions.width, dimensions.height));
        const frame = scale < 1 ? image.resize({ width: Math.round(dimensions.width * scale), height: Math.round(dimensions.height * scale) }) : image;
        if (generation === this.generation && !frame.isEmpty()) publish({ data: frame.toJPEG(75).toString('base64'), ...viewport,
          feedback: browserFrameFeedback(before, this.feedback.snapshot(), viewport.width, viewport.height) });
        captureFailed = false;
      } catch (error) {
        if (generation !== this.generation || this.page.isDestroyed()) return;
        // A live tab can briefly reject capture during native frame initialization/navigation.
        // Keep its existing screen loop alive; only the actual destroyed event ends the source.
        if (!captureFailed) log.warn('Could not watch the task browser tab', { error: String(error) });
        captureFailed = true;
      }
      if (generation === this.generation) { this.timer = setTimeout(() => { void capture(); }, 250); this.timer.unref(); }
    };
    await capture();
  }

  async stopScreen(): Promise<void> {
    this.generation++;
    clearTimeout(this.timer);
    this.lease?.dispose(); this.lease = undefined;
    if (!this.page.isDestroyed()) {
      this.page.removeListener('destroyed', this.destroyed);
      this.page.removeListener('did-start-loading', this.changed).removeListener('did-stop-loading', this.changed).removeListener('did-navigate', this.changed)
        .removeListener('did-navigate-in-page', this.changed).removeListener('page-title-updated', this.changed);
    }
  }

  isDestroyed(): boolean { return this.page.isDestroyed(); }
  state(): SessionAppPageState {
    return { url: this.page.getURL(), title: this.page.getTitle(), isLoading: this.page.isLoading(),
      canGoBack: this.page.navigationHistory.canGoBack(), canGoForward: this.page.navigationHistory.canGoForward() };
  }

  prompts(ask: (value: ProjectionAsk | null) => boolean) {
    const hand = this.hand = holdRemoteHand(this.page, ask);
    return hand;
  }

  async input(method: string, params: Record<string, unknown>): Promise<void> {
    if (this.page.isDestroyed()) throw new Error('The task browser tab was closed');
    const inject = <T>(send: () => T): T => this.hand ? this.hand.inject(send) : send();
    // Passing over the page and letting go take it from nobody.
    if (method === 'Input.insertText' || params.type === 'mousePressed' || params.type === 'mouseWheel' || params.type === 'keyDown') await this.hand?.take();
    if (method === 'Input.dispatchMouseEvent') { inject(() => sendPointer(this.page, params)); return; }
    if (method === 'Input.insertText' || method === 'Input.dispatchKeyEvent') { await inject(() => nativePageKeyboard(this.page, method, params)); return; }
    throw new Error('Unsupported page input');
  }

  async control(control: SessionAppPageControl): Promise<SessionAppPageControlResult> {
    // The toolbar over there: what a page asks before it is left is for who pressed it.
    if (control.action === 'navigate' || control.action === 'back' || control.action === 'forward' || control.action === 'reload') await this.hand?.take();
    switch (control.action) {
      case 'annotate': {
        const target = await this.page.executeJavaScript(browserAnnotationScript(control.query)) as BrowserAnnotationTarget;
        if (!control.capture) return { target };
        const image = await this.page.capturePage(undefined, { stayHidden: true });
        if (image.isEmpty() || this.page.getURL() !== target.url) throw new Error('The page changed during selection');
        return { target, screenshot: `data:image/png;base64,${image.toPNG().toString('base64')}` };
      }
      // Watching a native tab does not resize the person's desktop. The picture retains its viewport and fits the phone.
      case 'resize': return;
      case 'navigate': {
        if (!isExternalHttpUrl(control.url)) throw new Error('Only web pages open here');
        const { href } = new URL(control.url);
        await leavePage(this.page, () => this.page.loadURL(href)); return;
      }
      case 'back': if (this.page.navigationHistory.canGoBack()) leavePage(this.page, () => this.page.navigationHistory.goBack()); return;
      case 'forward': if (this.page.navigationHistory.canGoForward()) leavePage(this.page, () => this.page.navigationHistory.goForward()); return;
      case 'reload': leavePage(this.page, () => this.page.reload()); return;
      case 'stop': this.page.stop(); return;
    }
  }
}

export function nativeSessionAppPageForScreen(sessionId: string): SessionAppPageScreenTarget | null {
  // The page its agent is working, before the one looked at last.
  const pages = browserWebContentsRegistry.browsersOfSession(sessionId), worked = heldTaskPage(sessionId)?.browserId;
  const selected = pages.find(({ browserId }) => browserId === worked) ?? pages.find(({ browserId }) => agentBrowserStateOf(browserId) !== 'idle') ?? pages[0];
  return selected ? new NativeSessionAppPageScreen(selected.webContents) : null;
}
