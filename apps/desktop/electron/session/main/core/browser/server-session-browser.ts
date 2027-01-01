import { browserAnnotationScript, type BrowserAnnotationTarget } from '@shared/browser-annotation';
import type { LeasablePage } from './page-protocol';
import { liveWindowSourcesChanged } from '../app-pages/live-window-source-changes';
import { type ChildProcess } from 'node:child_process';
import { spawn, execFile } from '@gugu/core/local/childProcess';
import { EventEmitter } from 'node:events';
import { onErrorEvents } from '@gugu/session-shared';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import { runPrivateLogin, type PrivateLoginInput, type PrivateLoginOutcome } from './server-private-login';
import { browserPageFeedback } from '@shared/browser-page-feedback';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import { randomUUID } from 'node:crypto';
import { PageScreencast, type ScreencastFrame } from './page-screencast';
import { cssPixelScreenshot } from './css-pixel-screenshot';
import { FOCUSED_ELEMENT } from '@shared/browser-page-copy';
import { isExternalHttpUrl } from './browser-window-open';

/**
 * #1607 node 4b — a Gugu server's task pages (owner decision 11-08): one headless Chromium ("new" headless) per
 * account, started by gugu-server on the first lease and owned by it. A task gets one page, kept across leases so its
 * sign-ins and state stay; the account's profile directory keeps logins across restarts. No virtual display, never
 * another process's display, no third-party browser service. The user agent does not announce HeadlessChrome.
 *
 * The browser speaks CDP over `--remote-debugging-pipe` (no port). Each page is handed to the shared
 * `createPageProtocol` as a `LeasablePage`: the same restricted page protocol,
 * maintenance rules and lease teardown as a desktop tab — this file only supplies the page.
 */

type CdpMessage = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string }; sessionId?: string };

/** One painted picture of a task page: JPEG, and the page's CSS pixel size it maps input to. */
export type SessionAppPageScreenFrame = { data: string; width: number; height: number;
  feedback?: ReturnType<typeof import('@shared/browser-page-feedback').browserFrameFeedback> };

type PendingReply = {
  method: string;
  sessionId?: string;
  targetId?: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
};
// Discovery and the reply that created a target can arrive in the same pipe read as its destruction.
const RECENT_CLOSURE_LIMIT = 128;

function rememberClosure(ids: Set<string>, id: string) {
  ids.add(id);
  if (ids.size > RECENT_CLOSURE_LIMIT) {
    const oldest = ids.values().next();
    if (!oldest.done) ids.delete(oldest.value);
  }
}

/** A pipe-connected Chromium: commands, events and one exit. */
export class PipeConnection extends EventEmitter {
  private next = 0;
  private readonly pending = new Map<number, PendingReply>();
  private readonly sessionTargets = new Map<string, string>();
  private readonly recentlyDestroyed = new Set<string>();
  private readonly recentlyDetached = new Set<string>();
  private buffer = '';
  closed: Error | null = null;

  constructor(private readonly write: Writable, read: Readable) {
    super();
    read.setEncoding('utf8');
    read.on('data', (chunk: string) => {
      this.buffer += chunk;
      let end: number;
      while ((end = this.buffer.indexOf('\0')) >= 0) {
        const text = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        let message: CdpMessage;
        try { message = JSON.parse(text) as CdpMessage; }
        catch { this.fail(new Error('Invalid browser debugging pipe message')); return; }
        this.receive(message);
      }
    });
    read.on('close', () => this.fail(new Error('the task browser exited')));
  }

  private receive(message: CdpMessage) {
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) {
        waiter.reject(new Error(message.error.message));
      } else {
        if (waiter.method === 'Target.attachToTarget' && waiter.targetId) {
          const sessionId = (message.result as { sessionId?: unknown } | undefined)?.sessionId;
          if (typeof sessionId === 'string' && !this.recentlyDetached.has(sessionId)) this.sessionTargets.set(sessionId, waiter.targetId);
        }
        waiter.resolve(message.result);
      }
      return;
    }
    this.targetEvent(message);
    this.emit('event', message);
  }

  private targetEvent({ method, params }: CdpMessage) {
    const info = params?.targetInfo as { targetId?: unknown } | undefined;
    const targetId = info?.targetId;
    if (method === 'Target.attachedToTarget' && typeof targetId === 'string' &&
      !this.recentlyDestroyed.has(targetId) && typeof params?.sessionId === 'string') {
      if (!this.recentlyDetached.has(params.sessionId)) this.sessionTargets.set(params.sessionId, targetId);
    } else if (method === 'Target.detachedFromTarget' && typeof params?.sessionId === 'string') {
      const sessionId = params.sessionId;
      this.forgetSession(sessionId);
      this.rejectPending(waiter => waiter.sessionId === sessionId, new Error('Session with given id not found'));
    } else if (method === 'Target.targetDestroyed' && typeof params?.targetId === 'string') {
      const destroyed = params.targetId;
      rememberClosure(this.recentlyDestroyed, destroyed);
      // A vanished target may never answer. Leave its sibling sessions and browser-level requests running.
      this.rejectPending(
        waiter => waiter.targetId === destroyed || this.targetForSession(waiter.sessionId) === destroyed,
        new Error('No target with given id found'),
      );
      for (const [sessionId, target] of this.sessionTargets) if (target === destroyed) this.forgetSession(sessionId);
    }
  }

  private forgetSession(sessionId: string) {
    this.sessionTargets.delete(sessionId);
    rememberClosure(this.recentlyDetached, sessionId);
  }

  private targetForSession(sessionId?: string) {
    return sessionId === undefined ? undefined : this.sessionTargets.get(sessionId);
  }

  private rejectPending(matches: (waiter: PendingReply) => boolean, error: Error) {
    for (const [id, waiter] of this.pending) {
      if (!matches(waiter)) continue;
      this.pending.delete(id);
      waiter.reject(error);
    }
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed);
    if (sessionId && this.recentlyDetached.has(sessionId)) return Promise.reject(new Error('Session with given id not found'));
    const targetId = method.startsWith('Target.') && typeof params.targetId === 'string' ? params.targetId : this.targetForSession(sessionId);
    if (targetId && this.recentlyDestroyed.has(targetId)) return Promise.reject(new Error('No target with given id found'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const waiter: PendingReply = { method, sessionId, targetId, resolve, reject };
      this.pending.set(id, waiter);
      try {
        this.write.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  fail(error: Error) {
    if (this.closed) return;
    this.closed = error;
    this.rejectPending(() => true, error);
    this.sessionTargets.clear();
    this.recentlyDestroyed.clear();
    this.recentlyDetached.clear();
    this.emit('closed', error);
  }
}

/** The frame element the keyboard is in, when a script of this document cannot enter it; otherwise null. */
const FOCUSED_CLOSED_FRAME = `(() => {
  const element = ${FOCUSED_ELEMENT};
  return element && /^(IFRAME|FRAME)$/.test(element.tagName) && !element.contentDocument ? element : null;
})()`;

/** One task's page as a WebContents-shaped object; each `attach` is one flattened CDP session on its target. */
/** @internal exported for tests */
export class PageTarget extends EventEmitter implements LeasablePage {
  private captureCommand(method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    if (!this.watchSession || this.destroyed) throw new Error('The task browser page closed');
    return this.connection.send(method, params, this.watchSession);
  }
  readonly feedback = browserPageFeedback(this);
  private session: string | null = null;
  private readonly children = new Set<string>();
  private readonly native = new EventEmitter();
  private destroyed = false;
  /** The host's own session: navigation and loading state for the shared navigation guard, never lent. */
  private watchSession: string | null = null;
  /** The size a viewer gave the page, held by the watch session. */
  private size: Record<string, unknown> | null = null;
  /** Who a dialog goes to while the page is watched (@@@remote-hand), and the one they have not answered. */
  private asker: ((value: ProjectionAsk | null) => boolean) | null = null;
  private asked: string | null = null;
  private mainFrame: string | null = null;
  private loading = false;
  private history: { entries: { url: string }[]; ids: number[]; index: number } = { entries: [], ids: [], index: -1 };
  title = '';
  url = 'about:blank';
  private readonly capture = new PageScreencast(
    (method, params) => this.captureCommand(method, params), this.feedback,
    () => !this.destroyed && !!this.watchSession, error => this.emit('screen-error', error),
  );

  constructor(private readonly connection: PipeConnection, readonly targetId: string) {
    super();
    connection.on('event', this.onEvent);
  }

  private readonly onEvent = (message: CdpMessage) => {
    if (this.onTarget(message)) return;
    if (this.watchSession && message.sessionId === this.watchSession) return this.onWatch(message);
    if (!this.session || !message.sessionId) return;
    if (message.sessionId !== this.session && !this.children.has(message.sessionId)) return;
    if (message.method === 'Target.attachedToTarget') this.children.add(String(message.params?.sessionId));
    if (message.method === 'Target.detachedFromTarget') this.children.delete(String(message.params?.sessionId));
    // Electron's debugger reports the page's own events without a session id.
    this.native.emit('message', {}, message.method, message.params ?? {}, message.sessionId === this.session ? '' : message.sessionId);
  };


  private onTarget(message: CdpMessage): boolean {
    switch (message.method) {
      case 'Target.targetDestroyed':
        if (message.params?.targetId !== this.targetId) return false;
        this.destroy();
        return true;
      case 'Target.targetInfoChanged': {
        const info = message.params?.targetInfo as { targetId?: string; url?: string } | undefined;
        if (info?.targetId === this.targetId) { this.url = info.url ?? this.url; this.changed(); void this.readTitle(); }
        return true;
      }
      case 'Target.detachedFromTarget':
        if (message.params?.sessionId !== this.session) return false;
        this.session = null;
        this.children.clear();
        this.native.emit('detach', {}, 'target closed');
        return true;
      default: return false;
    }
  }

  readonly debugger = {
    attach: (): void => {
      if (this.destroyed) throw new Error('the task page was closed');
      if (this.session) throw new Error('Another debugger is already attached to this task page');
      // Electron attaches synchronously; reserve the slot and resolve the session before the first command.
      this.session = 'attaching';
      this.attaching = this.connection.send('Target.attachToTarget', { targetId: this.targetId, flatten: true }).then((result) => {
        if (this.destroyed) {
          this.session = null;
          throw new Error('the task page was closed');
        }
        this.session = (result as { sessionId: string }).sessionId;
      }, (error: Error) => { this.session = null; throw error; });
      void this.attaching.catch(() => {});
    },
    detach: (): void => {
      const session = this.session;
      this.session = null;
      this.children.clear();
      if (session && session !== 'attaching') void this.connection.send('Target.detachFromTarget', { sessionId: session }).catch(() => {});
    },
    isAttached: (): boolean => this.session !== null,
    sendCommand: async (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> => {
      await this.attaching;
      if (!this.session || this.session === 'attaching') throw new Error('the task page debugger is not attached');
      if (sessionId && !this.children.has(sessionId)) throw new Error('unknown session');
      // @@@capture-keeps-the-size - A clipped capture puts the page's metrics back to those of the session that took it: by
      // the agent's, which set none, a viewer's screen density was gone. The session that holds the size takes it.
      const holds = this.size && !sessionId && method === 'Page.captureScreenshot' ? this.watchSession : null;
      return this.connection.send(method, params, holds || sessionId || this.session);
    },
    on: (event: string, listener: Parameters<EventEmitter['on']>[1]) => this.native.on(event, listener),
    removeListener: (event: string, listener: Parameters<EventEmitter['on']>[1]) => this.native.removeListener(event, listener),
  };
  private attaching: Promise<void> = Promise.resolve();

  /**
   * Electron's navigation events, from the host's watch session — what page-navigation-access.ts uses to revoke a
   * lease before a local document can be read: did-start-navigation / did-navigate / did-stop-loading.
   */
  private onWatch(message: CdpMessage) {
    const params = message.params ?? {};
    if (message.method === 'Page.screencastFrame') { this.capture.frame(params as ScreencastFrame); return; }
    if (message.method === 'Page.javascriptDialogOpening') { this.onDialog(params); return; }
    if (message.method === 'Page.javascriptDialogClosed') { if (this.asked) this.asker?.(null); this.asked = null; return; }
    if (message.method === 'Page.frameNavigated') { this.onDocument(params.frame); return; }
    // @@@new-document-keeps-the-size - A new document is laid out at the viewer's size but filmed at the window's until
    // the size is set again: once it is parsed, and for one that back or forward brings back whole, once it has stopped.
    if (this.size && (message.method === 'Page.domContentEventFired'
      || message.method === 'Page.frameStoppedLoading' && params.frameId === this.mainFrame)) {
      void this.connection.send('Emulation.setDeviceMetricsOverride', this.size, this.watchSession!).catch(() => {});
    }
    this.onFrameEvent(message.method, params);
  }

  private onFrameEvent(method: string | undefined, params: Record<string, unknown>): void {
    if (params.frameId !== this.mainFrame) return;
    switch (method) {
      case 'Page.frameStartedNavigating':
        this.emit('did-start-navigation', { isMainFrame: true, url: String(params.url) });
        break;
      case 'Page.frameStartedLoading':
        this.loading = true;
        this.changed();
        break;
      case 'Page.frameStoppedLoading':
        this.stopLoading();
        break;
      case 'Page.navigatedWithinDocument':
        this.url = String(params.url);
        void this.readHistory();
        break;
    }
  }

  private stopLoading(): void {
    this.loading = false;
    this.emit('did-stop-loading', {});
    this.changed();
    void this.readTitle();
    // @@@history-after-load - The read at the commit (onDocument) can be answered "Not attached to an active page" while
    // Chrome is still handing the tab to the new page, and back / forward then stayed as on the page before.
    void this.readHistory();
  }

  private onDocument(value: unknown): void {
    const frame = value as { id?: string; parentId?: string; url?: string; urlFragment?: string; unreachableUrl?: string } | undefined;
    if (!frame || frame.parentId || frame.id !== this.mainFrame) return;
    // An address that did not open: Chrome shows its own error document and names the address apart. As in Electron, the
    // page is at that address; taken for the error document's, the agent's lease was revoked and the tab stayed unusable.
    this.url = frame.unreachableUrl ?? (frame.url ?? '') + (frame.urlFragment ?? '');
    this.feedback.invalidate();
    this.emit('did-navigate', {}, this.url);
    void this.readHistory();
  }

  /** The agent is told of the same dialog, and whichever answers first answers it. */
  private onDialog(params: Record<string, unknown>) {
    const { type, message, url } = params as { type?: string; message?: string; url?: string };
    if (type !== 'alert' && type !== 'confirm' && type !== 'beforeunload') return;
    const id = randomUUID(), address = URL.canParse(url ?? '') ? new URL(url!) : null;
    const site = address?.protocol === 'http:' || address?.protocol === 'https:' ? address.host : '';
    if (this.asker?.({ id, kind: type === 'beforeunload' ? 'leave' : type, message: String(message ?? ''), site })) this.asked = id;
  }

  /**
   * Run where the keyboard is. A script enters the frames of its own origin; one it cannot enter is followed from
   * outside, into a world of its own there, or into its own target when it runs in another process (another site).
   */
  async inFocus(code: string): Promise<unknown> {
    if (!this.watchSession || this.destroyed) throw new Error('The task browser page closed');
    let session = this.watchSession, contextId: number | undefined;
    const attached: string[] = [];
    const evaluate = async (expression: string, returnByValue: boolean) => await this.connection.send('Runtime.evaluate',
      { expression, returnByValue, userGesture: true, ...(contextId === undefined ? {} : { contextId }) }, session) as { result?: { value?: unknown; objectId?: string } };
    try {
      for (;;) {
        const frame = (await evaluate(FOCUSED_CLOSED_FRAME, false)).result?.objectId;
        if (!frame) return (await evaluate(code, true)).result?.value;
        const { node } = await this.connection.send('DOM.describeNode', { objectId: frame }, session) as { node: { frameId?: string } };
        if (!node.frameId) throw new Error('The focused frame cannot be reached');
        // A frame of another process is not one of this target's: it has no world to make here.
        const world = await this.connection.send('Page.createIsolatedWorld', { frameId: node.frameId }, session)
          .then(value => (value as { executionContextId: number }).executionContextId, () => undefined);
        if (world === undefined) {
          ({ sessionId: session } = await this.connection.send('Target.attachToTarget', { targetId: node.frameId, flatten: true }) as { sessionId: string });
          attached.push(session);
        }
        contextId = world;
      }
    } finally {
      for (const sessionId of attached) void this.connection.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  prompts(ask: (value: ProjectionAsk | null) => boolean) {
    this.asker = ask;
    return {
      answer: (id: string, choice: string | null) => {
        // With nobody to answer, it waits for the agent, as it does unwatched.
        if (this.asked !== id || choice === null || !this.watchSession || this.destroyed) return;
        this.asked = null;
        void this.connection.send('Page.handleJavaScriptDialog', { accept: choice === 'ok' }, this.watchSession).catch(() => {});
      },
      end: () => { this.asker = null; this.asked = null; },
    };
  }

  /**
   * The page as the person sees it on another computer (#1607 node 5): JPEG frames whenever Chrome paints it,
   * in its CSS pixel space (@@@page-frames). On the host's own session.
   */
  async startScreen(onFrame: (frame: SessionAppPageScreenFrame) => void): Promise<void> {
    if (!this.watchSession || this.destroyed) throw new Error('the task page was closed');
    await this.capture.start(onFrame);
  }

  async stopScreen(): Promise<void> {
    this.capture.stop();
    this.size = null;
    // The size a viewer gave the page goes with the last of them. Not waited for: a busy page answers late.
    if (this.watchSession && !this.destroyed) void this.connection.send('Emulation.clearDeviceMetricsOverride', {}, this.watchSession).catch(() => {});
  }

  /** The person's own input on this page: they act on it directly, as on a page in their own window. */
  input(method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent' | 'Input.insertText', params: Record<string, unknown>): Promise<unknown> {
    if (!this.watchSession || this.destroyed) return Promise.reject(new Error('the task page was closed'));
    return this.connection.send(method, params, this.watchSession);
  }

  /** Watch from creation, before any lease can miss a navigation. */
  watch(): Promise<void> {
    if (this.watchFlight) return this.watchFlight;
    if (this.watchSession) return Promise.resolve();
    return this.watchFlight = this.attachWatch().finally(() => { this.watchFlight = undefined; });
  }

  private watchFlight?: Promise<void>;

  private async attachWatch(): Promise<void> {
    const { sessionId } = await this.connection.send('Target.attachToTarget', { targetId: this.targetId, flatten: true }) as { sessionId: string };
    if (this.destroyed) throw new Error('the task page was closed');
    this.watchSession = sessionId;
    await this.connection.send('Page.enable', {}, sessionId);
    if (this.destroyed) throw new Error('the task page was closed');
    const tree = await this.connection.send('Page.getFrameTree', {}, sessionId) as { frameTree: { frame: { id: string; url: string } } };
    const frame = tree.frameTree.frame;
    this.mainFrame = frame.id;
    await this.readHistory();
    // @@@load-before-frame-tree - Chrome can finish the first load between Page.enable and this frame tree: its
    // frameStoppedLoading then arrives while the main frame is still unknown and is dropped, and the title stays the
    // address read before the page had one. So read the title now.
    void this.readTitle();
  }

  private async readHistory() {
    if (!this.watchSession || this.destroyed) return;
    const read = await this.connection.send('Page.getNavigationHistory', {}, this.watchSession).catch(() => null) as
      { currentIndex: number; entries: { id: number; url: string }[] } | null;
    if (!read) return;
    // A page that has not committed yet reports '' — the same empty document Electron calls about:blank.
    this.history = { entries: read.entries.map(({ url }) => ({ url: url || 'about:blank' })), ids: read.entries.map(({ id }) => id), index: read.currentIndex };
    this.changed();
  }

  /** The page's title, from the page: the browser's own copy can still be the address long after it loaded. */
  private async readTitle() {
    if (!this.watchSession || this.destroyed) return;
    const read = await this.connection.send('Runtime.evaluate', { expression: 'document.title || location.host', returnByValue: true }, this.watchSession).catch(() => null) as
      { result?: { value?: unknown } } | null;
    const title = read?.result?.value;
    if (typeof title === 'string' && title !== this.title) { this.title = title; this.changed(); }
  }

  /** What the person's toolbar shows for this page on another computer. */
  state(): SessionAppPageState {
    const { index, ids } = this.history;
    return { url: this.url, title: this.title, isLoading: this.loading, canGoBack: index > 0, canGoForward: index >= 0 && index < ids.length - 1 };
  }

  private changed() { if (!this.destroyed) this.emit('state'); }

  /**
   * The person's toolbar on another computer: what the same toolbar does to a page on their own (go to an address, back,
   * forward, reload, stop), and the size of the tab it fills there.
   */
  async control(control: SessionAppPageControl): Promise<SessionAppPageControlResult> {
    const session = this.watchSession;
    if (!session || this.destroyed) throw new Error('the task page was closed');
    switch (control.action) {
      case 'annotate': return this.annotate(control, session);
      case 'navigate': {
        // The same pages the agent's lease may load: web pages, not this machine's own documents.
        if (!isExternalHttpUrl(control.url)) throw new Error('Only web pages open here');
        await this.connection.send('Page.navigate', { url: control.url }, session);
        return;
      }
      case 'back':
      case 'forward': {
        const id = this.history.ids[this.history.index + (control.action === 'back' ? -1 : 1)];
        if (id !== undefined) await this.connection.send('Page.navigateToHistoryEntry', { entryId: id }, session);
        return;
      }
      case 'reload': await this.connection.send('Page.reload', {}, session); return;
      case 'stop': await this.connection.send('Page.stopLoading', {}, session); return;
      case 'resize': {
        const size = { width: control.width, height: control.height, deviceScaleFactor: control.scale, mobile: false };
        await this.connection.send('Emulation.setDeviceMetricsOverride', size, session);
        this.size = size;
        return;
      }
    }
  }

  private async annotate(control: Extract<SessionAppPageControl, { action: 'annotate' }>, session: string): Promise<SessionAppPageControlResult> {
    const read = await this.connection.send('Runtime.evaluate', { expression: browserAnnotationScript(control.query), returnByValue: true }, session) as { result?: { value?: BrowserAnnotationTarget }; exceptionDetails?: unknown };
    const target = read.result?.value;
    if (read.exceptionDetails || !target) throw new Error('The selected page could not be read');
    if (!control.capture) return { target };
    // The comment's picture goes to the agent: CSS pixels, as its own pictures (@@@css-pixel-picture).
    const capture = await cssPixelScreenshot((method, params = {}) => this.connection.send(method, params, session), { format: 'png' });
    if (!capture.data || this.url !== target.url) throw new Error('The page changed during selection');
    return { target, screenshot: `data:image/png;base64,${capture.data}` };
  }

  readonly navigationHistory = {
    getAllEntries: () => this.history.entries,
    getActiveIndex: () => this.history.index,
    // CDP cannot remove one entry. Refusing makes the shared guard revoke the lease instead (fail closed).
    removeEntryAtIndex: () => false,
  };

  isLoading() { return this.loading; }
  isLoadingMainFrame() { return this.loading; }
  isDestroyed() { return this.destroyed; }
  getTitle() { return this.title; }
  getURL() { return this.url; }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.capture.stop();
    this.connection.off('event', this.onEvent);
    this.emit('destroyed');
  }
}

/** Chrome's own user agent, minus the headless marker (reduced UA form: major.0.0.0). */
export function sessionBrowserUserAgent(versionOutput: string, platform: NodeJS.Platform = process.platform): string {
  const major = /(\d+)\.\d+\.\d+\.\d+/.exec(versionOutput)?.[1];
  if (!major) throw new Error(`Cannot read the task browser version from "${versionOutput.trim()}"`);
  const os = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

export function sessionBrowserArguments(profile: string, userAgent: string, root: boolean): string[] {
  return [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, `--user-agent=${userAgent}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    '--password-store=basic', '--use-mock-keychain',
    // Task pages are windows of their own (gugu-dev#2961). On macOS headless Chrome stacks new windows over each other
    // and hides the covered ones, which then paint no screencast frames; every task's page stays painted.
    '--disable-backgrounding-occluded-windows',
    ...(root ? ['--no-sandbox'] : []),
    'about:blank',
  ];
}

/** A task page as another computer watches and drives it. */
export interface SessionAppPageScreenTarget {
  feedback?: import('@shared/browser-page-feedback').BrowserPageFeedback;
  /** The page shown, when that is not this object itself: targets of one surface share one screen. */
  readonly surface?: object;
  startScreen(onFrame: (frame: SessionAppPageScreenFrame) => void): Promise<void>;
  stopScreen(): Promise<void>;
  /** Commands reach the page in the order of these calls, though one may be answered after the next is made. */
  input(method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent' | 'Input.insertText', params: Record<string, unknown>): Promise<unknown>;
  /** What `code` comes to in the frame that has the keyboard. */
  inFocus(code: string): Promise<unknown>;
  state(): SessionAppPageState;
  control(control: SessionAppPageControl): Promise<SessionAppPageControlResult>;
  /**
   * While the page is watched, what it asks of its person goes to the viewer acting on it (@@@remote-hand): `ask` is
   * false when there is none. `answer` with `null`: that viewer will not answer, the page deals with it where it is.
   */
  prompts?(ask: (value: ProjectionAsk | null) => boolean): { answer(id: string, choice: string | null): void; end(): void };
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
  on(event: 'state', listener: () => void): unknown;
  off(event: 'state', listener: () => void): unknown;
}

export interface ServerSessionBrowser {
  /** This task's page (opened at `url` the first time), as the shared page protocol's contents. */
  pageFor(sessionId: string, url: string | undefined, signal: AbortSignal): Promise<PageTarget>;
  /** The task's page if it has one already; watching never opens one. */
  existingPage(sessionId: string): Promise<PageTarget | null>;
  /** The task ended: close its page. */
  closeSession(sessionId: string): Promise<void>;
  /** A password login in a private context (server-private-login.ts); on success the task's page opens the site. */
  privateLogin(sessionId: string, input: Omit<PrivateLoginInput, 'website'>): Promise<PrivateLoginOutcome>;
  /** A page of this host's own, no task's: `html`, opened from a file of the browser's profile. */
  documentPage(name: string, html: string): Promise<{ evaluate(expression: string): Promise<unknown>; close(): void }>;
  dispose(): Promise<void>;
}

type RunningSessionBrowser = { process: ChildProcess; connection: PipeConnection };

export function createServerSessionBrowser(options: {
  binary: () => string | null;
  profile: string;
  /** Stands in for starting Chrome, for tests that play the browser themselves. */
  spawn?: () => { process: ChildProcess; connection: PipeConnection };
  log: { info(message: string, fields?: object): void; warn(message: string, fields?: object): void };
}): ServerSessionBrowser {
  let starting: Promise<RunningSessionBrowser> | null = null;
  const pages = new Map<string, Promise<PageTarget>>();

  async function spawnChrome() {
    const binary = options.binary();
    if (!binary) throw new Error('Opening web pages on this server needs Chrome or Chromium (GUGU_APP_BROWSER_CHROME selects it)');
    const version = (await promisify(execFile)(binary, ['--version'], { timeout: 15_000 })).stdout;
    const userAgent = sessionBrowserUserAgent(version);
    await mkdir(options.profile, { recursive: true });
    const child = spawn(binary, sessionBrowserArguments(options.profile, userAgent, process.getuid?.() === 0), {
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    const connection = new PipeConnection(child.stdio[3] as Writable, child.stdio[4] as Readable);
    // A failed spawn or a broken pipe ends this browser, never the host process.
    onErrorEvents([child, child.stderr, child.stdio[3] as Writable, child.stdio[4] as Readable], (error) => {
      connection.fail(new Error(`the task browser failed: ${error.message}`));
      options.log.warn('Task browser failed', { error: error.message });
    });
    child.once('exit', (code, signal) => {
      connection.fail(new Error(`the task browser exited (${signal ?? code})`));
      options.log.warn('Task browser exited', { code, signal, stderr: stderr.trim().slice(-500) });
    });
    return { process: child, connection, userAgent };
  }

  async function launch() {
    const { process: child, connection, userAgent } = options.spawn ? { ...options.spawn(), userAgent: undefined } : await spawnChrome();
    const running = { process: child, connection };
    connection.once('closed', () => {
      starting = null;
      for (const [id, ready] of pages) {
        pages.delete(id);
        void ready.then((target) => target.destroy(), () => {});
      }
    });
    try {
      await connection.send('Target.setDiscoverTargets', { discover: true });
    } catch (error) {
      starting = null;
      throw error;
    }
    options.log.info('Task browser started', { pid: child.pid, userAgent });
    return running;
  }

  function browser() {
    starting ??= launch().catch((error: unknown) => { starting = null; throw error; });
    return starting;
  }

  async function open(sessionId: string, url: string | undefined, current: () => boolean): Promise<PageTarget> {
    const { connection } = await browser();
    const address = url ?? 'about:blank';
    // Each task's page is the one tab of its own window (gugu-dev#2961): a tab behind another tab of its window is hidden,
    // and Chrome's screencast sends a hidden page no frames, so every task page but the newest froze on one picture.
    const { targetId } = await connection.send('Target.createTarget', { url: address, newWindow: true }) as { targetId: string };
    const target = new PageTarget(connection, targetId);
    target.url = address;
    target.on('screen-error', error => options.log.warn('Could not capture the task browser page', { error: String(error) }));
    try {
      await target.watch();
    } catch (error) {
      target.destroy();
      throw error;
    }
    target.once('destroyed', () => { if (current()) pages.delete(sessionId); });
    // Whoever watches this task while it had no page hears of this one.
    liveWindowSourcesChanged(sessionId);
    return target;
  }

  return {
    async pageFor(sessionId, url, signal) {
      signal.throwIfAborted();
      let page = pages.get(sessionId);
      if (!page) {
        const ready: Promise<PageTarget> = open(sessionId, url, () => pages.get(sessionId) === ready);
        page = ready;
        pages.set(sessionId, ready);
        void ready.catch(() => { if (pages.get(sessionId) === ready) pages.delete(sessionId); });
      }
      const target = await page;
      signal.throwIfAborted();
      if (target.isDestroyed()) {
        if (pages.get(sessionId) === page) pages.delete(sessionId);
        return this.pageFor(sessionId, url, signal);
      }
      return target;
    },
    async existingPage(sessionId) {
      const target = await pages.get(sessionId)?.catch(() => null);
      return target && !target.isDestroyed() ? target : null;
    },
    async closeSession(sessionId) {
      const page = pages.get(sessionId);
      pages.delete(sessionId);
      const target = await page?.catch(() => null);
      if (!target || target.isDestroyed()) return;
      const running = await starting?.catch(() => null);
      await running?.connection.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
      target.destroy();
    },
    async documentPage(name, html) {
      const { connection } = await browser();
      const file = path.join(options.profile, name);
      await writeFile(file, html);
      // A window of its own, as a task's page has: no task knows of it.
      const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank', newWindow: true }) as { targetId: string };
      const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
      const close = () => { void connection.send('Target.closeTarget', { targetId }).catch(() => {}); };
      const evaluate = async (expression: string) => {
        const reply = await connection.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId) as {
          result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } };
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
        return reply.result.value;
      };
      try {
        await connection.send('Page.navigate', { url: pathToFileURL(file).href }, sessionId);
        // The navigation's answer comes before the document has run its script.
        for (let tries = 0; await evaluate('location.protocol === "file:" && document.readyState === "complete"') !== true; tries++) {
          if (tries === 200) throw new Error(`The task browser did not load ${name}`);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      } catch (error) { close(); throw error; }
      return { evaluate, close };
    },
    async privateLogin(sessionId, input) {
      const { connection } = await browser();
      const outcome = await runPrivateLogin((method, params, session) => connection.send(method, params, session), connection, input);
      if (outcome.status === 'submitted_unconfirmed') {
        const page = await this.existingPage(sessionId);
        await page?.control({ action: 'navigate', url: input.origin }).catch(() => {});
      }
      return outcome;
    },
    async dispose() {
      const running = await starting?.catch(() => null);
      starting = null;
      if (!running) return;
      const child = running.process;
      if (child.exitCode !== null || child.signalCode !== null) return;
      // The profile stays in use until the browser has really exited.
      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
      await running.connection.send('Browser.close').catch(() => {});
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
      await exited;
      clearTimeout(timer);
    },
  };
}
