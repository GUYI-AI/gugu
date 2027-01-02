import { injectInput } from '../../../../foundation/person-input';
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
import { holdRemoteHand } from './page-remote-hand';
import { borrowDebugger } from './page-debugger';
import { PageScreencast, type ScreencastFrame } from './page-screencast';
import { leavePage } from './page-leaving';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import { browserPageFeedback, type BrowserPageFeedback } from '@shared/browser-page-feedback';

/**
 * A person's existing desktop tab watched from their phone; its native layout and owner stay in place.
 * `appTitle`: it is an App tab's page, which stays on its App and has no address to show.
 */
class NativeSessionAppPageScreen extends EventEmitter implements SessionAppPageScreenTarget {
  readonly feedback: BrowserPageFeedback;
  private lease: BrowserPageLease | undefined;
  private generation = 0;
  private hand: ReturnType<typeof holdRemoteHand> | undefined;
  private sending: Promise<void> = Promise.resolve();
  private screencast: PageScreencast;
  private publish: ((frame: SessionAppPageScreenFrame) => void) | undefined;
  private readonly changed = () => this.emit('state');
  private readonly destroyed = () => this.emit('destroyed');
  private readonly painted = (_event: unknown, method: string, params: unknown, frameSession?: string) => {
    if (method === 'Page.screencastFrame' && !frameSession) this.screencast.frame(params as ScreencastFrame);
  };
  // A driver taking the debugger over, or letting it go, ends the screencast that ran on it: it starts again on the one
  // there is by then (@@@borrowed-debugger), after whoever is taking it over has attached.
  private readonly detached = () => setImmediate(() => { if (this.publish) void this.screencast.start(this.publish); });

  constructor(private readonly page: WebContents, private readonly appTitle?: string) {
    super();
    this.feedback = browserPageFeedback(page);
    this.screencast = new PageScreencast(async (method, params) => {
      // Nothing needs attaching to stop a screencast that went with its attachment.
      if (method !== 'Page.stopScreencast') borrowDebugger(page.debugger);
      return page.debugger.isAttached() ? page.debugger.sendCommand(method, params) : undefined;
    }, this.feedback, () => !page.isDestroyed(),
    error => log.warn('Could not watch the task browser tab', { error: String(error) }), () => page.getZoomFactor());
  }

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
    // Behind other tabs or a minimised window, the page keeps painting for its viewer (@@@hidden-frames).
    lease.setActive(true);
    this.publish = publish;
    this.page.once('destroyed', this.destroyed);
    this.page.on('did-start-loading', this.changed).on('did-stop-loading', this.changed).on('did-navigate', this.changed)
      .on('did-navigate-in-page', this.changed).on('page-title-updated', this.changed);
    this.page.debugger.on('message', this.painted).on('detach', this.detached);
    await this.screencast.start(publish);
  }

  async stopScreen(): Promise<void> {
    this.generation++;
    this.publish = undefined;
    this.screencast.stop();
    this.lease?.dispose(); this.lease = undefined;
    if (!this.page.isDestroyed()) {
      this.page.removeListener('destroyed', this.destroyed);
      this.page.removeListener('did-start-loading', this.changed).removeListener('did-stop-loading', this.changed).removeListener('did-navigate', this.changed)
        .removeListener('did-navigate-in-page', this.changed).removeListener('page-title-updated', this.changed);
      this.page.debugger.removeListener('message', this.painted).removeListener('detach', this.detached);
    }
  }

  isDestroyed(): boolean { return this.page.isDestroyed(); }
  state(): SessionAppPageState {
    const history = this.appTitle === undefined ? this.page.navigationHistory : undefined;
    return { url: history ? this.page.getURL() : '', title: this.appTitle ?? this.page.getTitle(), isLoading: this.page.isLoading(),
      canGoBack: !!history?.canGoBack(), canGoForward: !!history?.canGoForward() };
  }

  prompts(ask: (value: ProjectionAsk | null) => boolean) {
    const hand = this.hand = holdRemoteHand(this.page, ask);
    return hand;
  }

  /**
   * @@@viewer-input - Through the page's debugger, as a driver's: it reaches the page and the frames of other sites in
   * it, in front or not, and no shortcut of this app's menu. Commands leave in the order they arrived; one is not waited
   * for before the next leaves, since a press that opened a dialog answers only once that is answered.
   */
  async input(method: string, params: Record<string, unknown>): Promise<void> {
    let answered: Promise<unknown> | undefined;
    const sent = this.sending.then(async () => {
      if (this.page.isDestroyed()) throw new Error('The task browser tab was closed');
      // Passing over the page and letting go take it from nobody.
      const acts = method === 'Input.insertText' || params.type === 'mousePressed' || params.type === 'mouseWheel' || params.type === 'rawKeyDown' || params.type === 'keyDown';
      if (acts) await this.hand?.take();
      const wheel = params.type === 'mouseWheel';
      // @@@wheel-pixels - Chromium takes points in the page's CSS pixels but a wheel's turn in the window's: on a tab
      // shown zoomed, the page's pixels are turned into those here.
      const zoom = wheel ? this.page.getZoomFactor() : 1;
      const send = () => {
        borrowDebugger(this.page.debugger);
        return injectInput(() => this.page.debugger.sendCommand(method, wheel
          ? { ...params, deltaX: Number(params.deltaX) * zoom, deltaY: Number(params.deltaY) * zoom } : params));
      };
      answered = this.hand ? this.hand.inject(send, wheel) : send();
      answered.catch(() => {});
    });
    this.sending = sent.catch(() => {});
    await sent;
    await answered;
  }

  /** Run in the frame that has the keyboard, which may be another site's. */
  inFocus(code: string): Promise<unknown> {
    return (this.page.focusedFrame ?? this.page.mainFrame).executeJavaScript(code, true);
  }

  private async annotate({ query, capture }: Extract<SessionAppPageControl, { action: 'annotate' }>): Promise<SessionAppPageControlResult> {
    const target = await this.page.executeJavaScript(browserAnnotationScript(query, capture)) as BrowserAnnotationTarget;
    if (!capture) return { target };
    const image = await this.page.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty() || this.page.getURL() !== target.url) throw new Error('The page changed during selection');
    return { target, screenshot: `data:image/png;base64,${image.toPNG().toString('base64')}` };
  }

  async control(control: SessionAppPageControl): Promise<SessionAppPageControlResult> {
    const goes = control.action === 'navigate' || control.action === 'back' || control.action === 'forward';
    if (goes && this.appTitle !== undefined) throw new Error('An App tab stays on its App');
    // The toolbar over there: what a page asks before it is left is for who pressed it.
    if (goes || control.action === 'reload') await this.hand?.take();
    switch (control.action) {
      case 'annotate': return this.annotate(control);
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

export function nativeSessionAppPageForScreen(sessionId: string, shown?: object): SessionAppPageScreenTarget | null {
  // In this order: a command runs on it now; `js` worked it last; it is lent to an agent or App; it is the one watched;
  // else the first. Each outweighs all that come after it.
  const worked = heldTaskPage(sessionId);
  const pages = browserWebContentsRegistry.browsersOfSession(sessionId).map(page => {
    const state = agentBrowserStateOf(page.browserId);
    return { contents: page.webContents, title: undefined as string | undefined, weight: (state === 'driving' ? 8 : 0) + (page.browserId === worked?.browserId ? 4 : 0)
      + (state !== 'idle' ? 2 : 0) + (page.webContents === shown ? 1 : 0) };
  });
  // An App tab's page is among them while it is the one `js` worked last: lent, and no browser lists it.
  const app = worked?.app;
  if (app && !app.page.isDestroyed()) pages.push({ contents: app.page, title: app.title, weight: 4 + 2 + (app.page === shown ? 1 : 0) });
  const [selected] = pages.sort((a, b) => b.weight - a.weight);
  return selected ? new NativeSessionAppPageScreen(selected.contents, selected.title) : null;
}
