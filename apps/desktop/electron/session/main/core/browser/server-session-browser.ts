import { browserAnnotationScript, type BrowserAnnotationTarget } from '@shared/browser-annotation';
import { type ChildProcess } from 'node:child_process';
import { spawn, execFile, windowsSystemProgram } from '@gugu/core/local/childProcess';
import { EventEmitter } from 'node:events';
import { onErrorEvents } from '@gugu/session-shared';
import { redactAll } from '@gugu/session-shared/logger';
import { mkdir } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { SessionAppPageControl, SessionAppPageControlResult, SessionAppPageState } from '@shared/browser-session-app-page';
import { runPrivateLogin, type PrivateLoginInput, type PrivateLoginStatus } from './server-private-login';
import { browserPageFeedback } from '@shared/browser-page-feedback';
import { FALLBACK_LOCALE } from '../../../../../shared/locale';
import { sessionHostLocale } from '../host-locale';
import { CaptureReplyTimeout, SessionAppPageCapture, type CaptureDocument, type ScreencastFrame } from './server-session-app-page-capture';
import { SessionAppPageViewport } from './session-page-viewport';
import { cssPixelScreenshot } from './css-pixel-screenshot';
import { CHROME_ERROR_PAGE_URL, READ_CHROME_ERROR_SCRIPT, sessionAppPageLoadFailure } from './session-page-load-error';
import { READ_FAVICONS_SCRIPT } from './session-page-favicons';
import { PageWindows } from './standalone-browser-window-targets';
import { windowPauser, type WindowClaim } from './session-window-pause';
import type { MenuFrame } from './standalone-context-menu-hit';
import { isExternalHttpUrl } from './browser-window-open';
import { standaloneBrowserLaunchFlags, type StandaloneBrowserLaunchPolicy } from './standalone-browser-launch-policy';

/**
 * #1607 node 4b — a Gugu server's task pages (owner decision 11-08): one headless Chromium ("new" headless) per
 * account, started by gugu-server on the first lease and owned by it. A task gets one page, kept across leases so its
 * sign-ins and state stay; the account's profile directory keeps logins across restarts. No virtual display, never
 * another process's display, no third-party browser service. The user agent does not announce HeadlessChrome.
 *
 * The browser speaks CDP over `--remote-debugging-pipe` (no port). Each page is handed to the shared
 * `createPageProtocol` as a WebContents-shaped object (`SessionAppPageContents`): the same restricted page protocol,
 * maintenance rules and lease teardown as a desktop tab — this file only supplies the page.
 */

type CdpMessage = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string }; sessionId?: string };

/** One painted picture of a task page: JPEG, and the page's CSS pixel size it maps input to. */
export type SessionAppPageScreenFrame = { data: string; width: number; height: number;
  feedback?: ReturnType<typeof import('@shared/browser-page-feedback').browserFrameFeedback> };

/** The subset of Electron's `WebContents` / `Debugger` that `createPageProtocol` uses. */
export interface SessionAppPageContents {
  /** Host-owned connection, independent of the restricted Agent debugger lease. Never exposed as an RPC. */
  hostCommand?(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Host layout zoom, never part of the restricted page protocol. */
  setZoomFactor?(factor: number): Promise<void>;
  sized?(): Promise<void>;
  /**
   * A page in a headless Chrome stays blocked by alert / confirm until the host answers. Events 'javascript-dialog' (type, message) and
   * 'javascript-dialog-closed', 'screening' (watched or not), 'agent-detached' tell the host; these answer and report.
   */
  answerJavaScriptDialog?(accept: boolean): Promise<void>;
  /** Someone is watching this page's picture right now. */
  isScreening?(): boolean;
  /** An agent holds the page with Page events on, so it receives dialogs and may answer them. */
  agentListening?(): boolean;
  /**
   * Windows this page opens (window.open, target=_blank) are reported as 'window-open' ({ url }, plus `popup` when Chrome created a page
   * for it). The tab opened for it names the target by that id (`pageFor`), or is closed.
   */
  reportNewWindows?(): void;
  /** Close an announced target the host did not adopt. */
  closeWindow?(popup: string): Promise<void>;
  /** This page is a window another page opened, shown in a tab: it was adopted, not loaded by Gugu. */
  readonly adoptedWindow?: boolean;
  /** Chrome hands file choosers over: 'file-chooser' (multiple, backendNodeId) is reported, `setFileInputFiles` fills the input. */
  interceptFileChoosers?(): Promise<void>;
  setFileInputFiles?(backendNodeId: number, files: string[]): Promise<void>;
  /** Reports the page's icons now ('page-favicon-updated'), also for a page that loaded before anyone listened. */
  announceFavicons?(): Promise<void>;
  readonly debugger: {
    attach(protocolVersion?: string): void;
    detach(): void;
    isAttached(): boolean;
    sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
    on(event: 'message' | 'detach', listener: (...args: never[]) => void): unknown;
    removeListener(event: 'message' | 'detach', listener: (...args: never[]) => void): unknown;
  };
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
  /** 'destroyed', and the navigation events the shared guard watches. */
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
  getTitle(): string;
  getURL(): string;
  isLoading(): boolean;
  readonly navigationHistory: { getAllEntries(): { url: string }[]; getActiveIndex(): number; removeEntryAtIndex(index: number): boolean };
}

type PendingReply = {
  method: string;
  sessionId?: string;
  targetId?: string;
  slowTrace?: ReturnType<typeof setTimeout>;
  stopWaiting?(): void;
  traced?: boolean;
  resolve(value: unknown): void;
  reject(error: Error): void;
};
type LifecycleTrace = (event: string, fields: object) => void;
const lifecycleMethods = new Set([
  'Target.attachToTarget', 'Target.createTarget', 'Target.getTargetInfo', 'Target.closeTarget',
  'Page.enable', 'Page.getFrameTree', 'Page.getNavigationHistory', 'Browser.close',
]);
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

  constructor(private readonly write: Writable, read: Readable, private readonly trace?: LifecycleTrace) {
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
      this.settleReply(message.id, waiter, message.error ? 'error-reply' : 'reply');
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
    if (method === 'Target.targetCreated' && typeof targetId === 'string') {
      this.trace?.('target-created', { targetId });
    } else if (method === 'Target.attachedToTarget' && typeof targetId === 'string' &&
      !this.recentlyDestroyed.has(targetId) && typeof params?.sessionId === 'string') {
      if (!this.recentlyDetached.has(params.sessionId)) this.sessionTargets.set(params.sessionId, targetId);
    } else if (method === 'Target.detachedFromTarget' && typeof params?.sessionId === 'string') {
      const sessionId = params.sessionId;
      this.forgetSession(sessionId);
      this.rejectPending(waiter => waiter.sessionId === sessionId, 'session-detached', new Error('Session with given id not found'));
    } else if (method === 'Target.targetDestroyed' && typeof params?.targetId === 'string') {
      const destroyed = params.targetId;
      rememberClosure(this.recentlyDestroyed, destroyed);
      this.trace?.('target-destroyed', { targetId: destroyed });
      // A vanished target may never answer. Leave its sibling sessions and browser-level requests running.
      this.rejectPending(
        waiter => waiter.targetId === destroyed || this.targetForSession(waiter.sessionId) === destroyed,
        'target-destroyed', new Error('No target with given id found'),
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

  private rejectPending(matches: (waiter: PendingReply) => boolean, phase: string, error: Error) {
    for (const [id, waiter] of this.pending) {
      if (!matches(waiter)) continue;
      this.pending.delete(id);
      this.settleReply(id, waiter, phase);
      waiter.reject(error);
    }
  }

  private traceReply(requestId: number, { method, sessionId, targetId }: PendingReply, phase: string) {
    this.trace?.('command', { requestId, method, sessionId, targetId, phase });
  }

  private settleReply(id: number, waiter: PendingReply, phase: string) {
    waiter.stopWaiting?.();
    clearTimeout(waiter.slowTrace);
    if (waiter.traced) this.traceReply(id, waiter, phase);
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string,
    wait?: { signal: AbortSignal; timeoutMs?: number; onTimeout?(error: CaptureReplyTimeout): void },
  ): Promise<unknown> {
    if (wait?.signal.aborted) return Promise.reject(wait.signal.reason);
    if (this.closed) return Promise.reject(this.closed);
    if (sessionId && this.recentlyDetached.has(sessionId)) return Promise.reject(new Error('Session with given id not found'));
    const targetId = method.startsWith('Target.') && typeof params.targetId === 'string' ? params.targetId : this.targetForSession(sessionId);
    if (targetId && this.recentlyDestroyed.has(targetId)) return Promise.reject(new Error('No target with given id found'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const waiter: PendingReply = { method, sessionId, targetId, resolve, reject };
      this.pending.set(id, waiter);
      if (this.trace) {
        const notePending = () => { waiter.traced = true; this.traceReply(id, waiter, 'pending'); };
        if (lifecycleMethods.has(method)) notePending();
        else {
          // Frequent input and frames only need a log if the reply stalls.
          waiter.slowTrace = setTimeout(notePending, 1_000);
          waiter.slowTrace.unref?.();
        }
      }
      if (wait) {
        const abandon = (phase: string, error: Error) => {
          if (!this.pending.delete(id)) return;
          this.settleReply(id, waiter, phase);
          reject(error);
        };
        const abort = () => abandon('document-changed', wait.signal.reason);
        const timeoutMs = wait.timeoutMs;
        const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
          const error = new CaptureReplyTimeout(method, id, timeoutMs);
          abandon('timed-out', error);
          wait.onTimeout?.(error);
        }, timeoutMs);
        timer?.unref?.();
        wait.signal.addEventListener('abort', abort, { once: true });
        waiter.stopWaiting = () => {
          clearTimeout(timer);
          wait.signal.removeEventListener('abort', abort);
        };
      }
      try {
        this.write.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
      } catch (error) {
        this.pending.delete(id);
        this.settleReply(id, waiter, 'write-error');
        reject(error);
      }
    });
  }

  fail(error: Error) {
    if (this.closed) return;
    this.closed = error;
    this.rejectPending(() => true, 'pipe-closed', error);
    this.sessionTargets.clear();
    this.recentlyDestroyed.clear();
    this.recentlyDetached.clear();
    this.emit('closed', error);
  }
}

const REQUEST_TARGET_AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
/** How long a frame or worker of another process may wait on one command before it is let run regardless. */
const REQUEST_TARGET_COMMAND_TIMEOUT_MS = 10_000;
type SharedWorkerClaim = { page: PageTarget; sessionId: string };
/** Per browser connection: each service or shared worker → the tabs' sessions attached to it; the first one prepares it. */
const sharedWorkers = new WeakMap<PipeConnection, Map<string, SharedWorkerClaim[]>>();
function sharedWorkerClaims(connection: PipeConnection, targetId: string): SharedWorkerClaim[] {
  let byTarget = sharedWorkers.get(connection);
  if (!byTarget) sharedWorkers.set(connection, byTarget = new Map());
  let claims = byTarget.get(targetId);
  if (!claims) byTarget.set(targetId, claims = []);
  return claims;
}


/** Keep the capture queue moving when Chrome does not answer for a disappearing or hidden surface. */
const PAGE_CAPTURE_REPLY_TIMEOUT_MS = 5_000;
/** One task's page as a WebContents-shaped object; each `attach` is one flattened CDP session on its target. */
/** @internal exported for tests */
export class PageTarget extends EventEmitter implements SessionAppPageContents {
  async hostCommand(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    // Reset commands use a fresh temporary page but do not depend on viewport setup.
    if (signal) {
      if (!this.watchSession || this.destroyed) throw new Error('The task browser page closed');
      return this.connection.send(method, params, this.watchSession, { signal });
    }
    // A resize can wait for navigation. That navigation cannot commit until we answer Fetch.
    if (!method.startsWith('Fetch.')) await this.viewport.ready();
    if (method === 'Page.captureScreenshot' && this.standalone) return this.captureScreenshot(params);
    if (!this.watchSession || this.destroyed) throw new Error('The task browser page closed');
    if (method === 'Page.reload') this.reloadAsked = true;
    return this.connection.send(method, params, this.watchSession);
  }
  get id() { return this.targetId; }
  get documentId() { return this.captureDocument.id; }

  /** Host operations must stay in the same document across both protocol round trips. */
  async evaluateIsolated(world: string, expression: string) {
    const document = this.captureDocument;
    if (!this.mainFrame || this.destroyed) throw new Error('The page is unavailable');
    const { executionContextId } = await this.hostCommand('Page.createIsolatedWorld',
      { frameId: this.mainFrame, worldName: world }, document.controller.signal) as { executionContextId: number };
    const reply = await this.hostCommand('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true },
      document.controller.signal) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (reply.exceptionDetails || document !== this.captureDocument) throw new Error('The page changed during the operation');
    return reply.result?.value;
  }

  async discardPopup(id: string) {
    await this.connection.send('Target.closeTarget', { targetId: id });
  }

  async hostFrame(frameId: string): Promise<MenuFrame | null> {
    if (!this.standalone || this.destroyed) return null;
    const { targetInfos } = await this.connection.send('Target.getTargets') as {
      targetInfos: { targetId: string; type: string }[];
    };
    if (!targetInfos.some(info => info.targetId === frameId && info.type === 'iframe')) return null;
    const { sessionId } = await this.connection.send('Target.attachToTarget', { targetId: frameId, flatten: true }) as { sessionId: string };
    return {
      send: (method, params) => this.connection.send(method, params, sessionId),
      close: async () => { await this.connection.send('Target.detachFromTarget', { sessionId }).catch(() => {}); },
    };
  }
  private readonly viewport = new SessionAppPageViewport((method, params) => {
    if (!this.watchSession || this.destroyed) throw new Error('The task browser page closed');
    return this.connection.send(method, params, this.watchSession);
  });
  private captureDocument: CaptureDocument = { id: 'uncommitted', controller: new AbortController() };
  private captureCommand(method: string, params: Record<string, unknown> | undefined, document: CaptureDocument): Promise<unknown> {
    if (!this.watchSession || this.destroyed) throw new Error('The task browser page closed');
    return this.connection.send(method, params, this.watchSession, this.standalone ? {
      signal: document.controller.signal, timeoutMs: PAGE_CAPTURE_REPLY_TIMEOUT_MS,
      onTimeout: ({ requestId, timeoutMs }) => this.emit('capture-timeout', {
        tabTargetId: this.targetId, documentId: document.id, method, requestId, timeoutMs,
      }),
    } : undefined);
  }
  private captureScreenshot(params: Record<string, unknown> = {}): Promise<unknown> {
    const document = this.captureDocument;
    return this.viewport.withStableLayout(() => this.captureCommand('Page.captureScreenshot', params, document));
  }
  setZoomFactor(factor: number): Promise<void> { return this.viewport.zoom(factor); }
  /** Resolves when Gugu has given the page the size of its pane; rejects if the page closes first. */
  sized(): Promise<void> {
    if (this.destroyed) return Promise.reject(new Error('The task browser page closed'));
    return new Promise((resolve, reject) => {
      const closed = () => reject(new Error('The task browser page closed'));
      this.once('destroyed', closed);
      void this.viewport.sized().then(() => { this.off('destroyed', closed); resolve(); });
    });
  }
  // The desktop's standalone browser captions in the app's language. A headless server has no person's language to
  // read: its captions use the product default.
  readonly feedback = browserPageFeedback(this, () => (this.standalone ? sessionHostLocale() : FALLBACK_LOCALE));
  get serializedScreenClose(): boolean { return this.standalone; }
  private session: string | null = null;
  private readonly children = new Set<string>();
  private readonly native = new EventEmitter();
  private destroyed = false;
  private screening = false;
  /** The agent's session asked for Page events: Chrome tells it about dialogs too. */
  private agentPage = false;
  /** The agent's session took the file chooser over, so the person is not asked as well. */
  private agentIntercept = false;
  private readonly windows: PageWindows;
  /** Set when a tab adopted this page as the window another page opened for it. */
  adoptedWindow = false;
  /** Gugu is closing this page itself, so Chrome closing it is not the page's doing. */
  private closing = false;
  private favicons: string[] = [];
  /** The host's own session: navigation and loading state for the shared navigation guard, never lent. */
  private watchSession: string | null = null;
  private mainFrame: string | null = null;
  private loading = false;
  /** The main frame shows Chrome's own error page, in place of a page that did not load. */
  private errorPage = false;
  /** Gugu (the person's toolbar, or the agent) asked for a reload that has not started yet. */
  private reloadAsked = false;
  /** Chrome is reloading its own error page, as it does about a second after one: not a load the person or Gugu asked for. */
  private chromeReload = false;
  private history: { entries: { url: string }[]; ids: number[]; index: number } = { entries: [], ids: [], index: -1 };
  title = '';
  url = 'about:blank';
  private readonly capture = new SessionAppPageCapture(
    (method, params, document) => this.captureCommand(method, params, document),
    () => this.captureDocument, this.feedback,
    () => !this.destroyed && !!this.watchSession, error => this.emit('screen-error', error),
  );

  constructor(private readonly connection: PipeConnection, readonly targetId: string, private readonly standalone = false) {
    super();
    this.windows = new PageWindows(connection, targetId, event => this.emit('window-open', event), error => this.emit('screen-error', error));
    connection.on('event', this.onEvent);
  }

  private readonly onEvent = (message: CdpMessage) => {
    if (this.onTarget(message)) return;
    if (message.sessionId && this.requestSessions.has(message.sessionId)) return this.onRequestSession(message.sessionId, message);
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
        if (!this.closing && this.standalone) this.emit('closed-by-page');
        this.destroy();
        return true;
      case 'Target.targetInfoChanged': {
        const info = message.params?.targetInfo as { targetId?: string; url?: string } | undefined;
        if (info?.targetId === this.targetId) { this.url = info.url ?? this.url; this.changed(); void this.readTitle(); }
        return true;
      }
      case 'Target.detachedFromTarget':
        if (this.standalone && this.watchSession && message.params?.sessionId === this.watchSession) {
          this.watchSession = null;
          return true;
        }
        if (message.params?.sessionId !== this.session) return false;
        this.session = null;
        this.children.clear();
        this.agentLetGo();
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
      this.agentLetGo();
      if (session && session !== 'attaching') void this.connection.send('Target.detachFromTarget', { sessionId: session }).catch(() => {});
    },
    isAttached: (): boolean => this.session !== null,
    sendCommand: async (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> => {
      await this.attaching;
      if (!this.session || this.session === 'attaching') throw new Error('the task page debugger is not attached');
      if (sessionId && !this.children.has(sessionId)) throw new Error('unknown session');
      if (!sessionId && method === 'Page.enable') this.agentPage = true;
      if (!sessionId && method === 'Page.disable') this.agentPage = false;
      if (!sessionId && method === 'Page.setInterceptFileChooserDialog') this.agentIntercept = params.enabled === true;
      if (method === 'Page.reload') this.reloadAsked = true;
      return this.connection.send(method, params, sessionId || this.session);
    },
    on: (event: 'message' | 'detach', listener: (...args: never[]) => void) => this.native.on(event, listener as (...args: unknown[]) => void),
    removeListener: (event: 'message' | 'detach', listener: (...args: never[]) => void) => this.native.removeListener(event, listener as (...args: unknown[]) => void),
  };
  private attaching: Promise<void> = Promise.resolve();

  /**
   * Electron's navigation events, from the host's watch session — what page-navigation-access.ts uses to revoke a
   * lease before a local document can be read: did-start-navigation / did-navigate / did-stop-loading.
   */
  private onWatch(message: CdpMessage) {
    const params = message.params ?? {};
    if (message.method === 'Page.screencastFrame') { this.capture.frame(params as ScreencastFrame); return; }
    if (this.onRequestTarget(message.method, params)) return;
    if (message.method === 'Page.frameNavigated') { this.onDocument(params.frame); return; }
    if (this.onFrameEvent(message.method, params)) return;
    if (this.standalone) this.forwardPageEvent(message.method, params);
  }

  private onFrameEvent(method: string | undefined, params: Record<string, unknown>): boolean {
    if (params.frameId !== this.mainFrame) return false;
    switch (method) {
      case 'Page.frameStartedNavigating':
        this.emit('did-start-navigation', { isMainFrame: true, url: String(params.url) });
        this.chromeReload = params.navigationType === 'reload' && this.errorPage && !this.reloadAsked;
        if (params.navigationType === 'reload') this.reloadAsked = false;
        return true;
      case 'Page.frameStartedLoading':
        if (!this.chromeReload) { this.loading = true; this.changed(); }
        return true;
      case 'Page.frameStoppedLoading':
        this.stopLoading();
        return true;
      case 'Page.navigatedWithinDocument':
        this.url = String(params.url);
        void this.readHistory();
        if (this.standalone) void this.readFavicons();
        return true;
      default: return false;
    }
  }

  private stopLoading(): void {
    const show = !this.chromeReload || !this.errorPage;
    this.chromeReload = false;
    if (!show) return;
    this.loading = false;
    this.emit('did-stop-loading', {});
    this.changed();
    void this.readTitle();
    // @@@history-after-load - The read at the commit (onDocument) can be answered "Not attached to an active page" while
    // Chrome is still handing the tab to the new page, and back / forward then stayed as on the page before.
    void this.readHistory();
    if (this.standalone) void this.readFavicons();
  }

  private onDocument(value: unknown): void {
    const frame = value as { id?: string; parentId?: string; loaderId?: string; url?: string; urlFragment?: string; unreachableUrl?: string } | undefined;
    if (!frame || frame.parentId || frame.id !== this.mainFrame) return;
    const failed = this.standalone && frame.url === CHROME_ERROR_PAGE_URL;
    this.errorPage = failed;
    this.url = failed ? frame.unreachableUrl ?? this.url : (frame.url ?? '') + (frame.urlFragment ?? '');
    if (this.standalone) {
      this.favicons = [];
      const previous = this.captureDocument;
      this.captureDocument = { id: frame.loaderId || 'uncommitted', controller: new AbortController() };
      previous.controller.abort(new Error('The page navigated before capture completed'));
    }
    this.feedback.invalidate();
    this.emit('did-navigate', {}, this.url);
    void this.readHistory();
    if (failed) void this.reportLoadFailure(this.url);
  }

  private forwardPageEvent(method: string | undefined, params: Record<string, unknown>): void {
    switch (method) {
      case 'Fetch.requestPaused': this.emit('request-paused', params); break;
      case 'Page.windowOpen':
        this.windows.request({ url: String(params.url || 'about:blank'),
          features: Array.isArray(params.windowFeatures) ? params.windowFeatures.map(String) : undefined,
          userGesture: params.userGesture === true ? true : params.userGesture === false ? false : undefined }, this.watchSession ?? undefined);
        break;
      case 'Page.fileChooserOpened':
        if (!this.agentIntercept) this.emit('file-chooser', { multiple: params.mode === 'selectMultiple', backendNodeId: Number(params.backendNodeId) });
        break;
      case 'Page.javascriptDialogOpening':
        this.emit('javascript-dialog', { type: String(params.type), message: String(params.message ?? '') });
        break;
      case 'Page.javascriptDialogClosed': this.emit('javascript-dialog-closed');
    }
  }

  private agentLetGo() {
    this.agentIntercept = false;
    if (!this.agentPage) return;
    this.agentPage = false;
    this.emit('agent-detached');
  }

  /** What Chrome's error page says went wrong, in the terms the built-in browser's `did-fail-load` uses. */
  private async reportLoadFailure(validatedURL: string) {
    const document = this.captureDocument;
    const read = await this.captureCommand('Runtime.evaluate', { expression: READ_CHROME_ERROR_SCRIPT, returnByValue: true }, document)
      .catch(() => null) as { result?: { value?: unknown } } | null;
    if (this.destroyed || this.captureDocument !== document) return;
    const line = typeof read?.result?.value === 'string' ? read.result.value : '';
    this.emit('did-fail-load', { ...sessionAppPageLoadFailure(line), validatedURL });
  }

  async reportNewWindows(): Promise<void> {
    if (this.standalone) await this.windows.enable();
  }

  keepWindow(popup: string, login: boolean): Promise<WindowClaim> { return this.windows.keep(popup, login); }

  windowHandedOff(popup: string): void { this.windows.windowHandedOff(popup); }

  closeWindow(popup: string): Promise<void> { return this.windows.close(popup); }

  /** Gugu is about to close this page: Chrome reporting it closed is no news. */
  expectClose(expected = true): void { this.closing = expected; }

  /** Reports the icons the page declares now, though they were reported before: for a tab that started listening after the page loaded. */
  async announceFavicons(): Promise<void> {
    this.favicons = [];
    await this.readFavicons();
  }

  /** The icons the page declares now; reported when they differ from what was last reported for this document. */
  private async readFavicons() {
    if (!this.watchSession || this.destroyed) return;
    const document = this.captureDocument;
    const read = await this.captureCommand('Runtime.evaluate', { expression: READ_FAVICONS_SCRIPT, returnByValue: true }, document)
      .catch(() => null) as { result?: { value?: unknown } } | null;
    if (this.destroyed || this.captureDocument !== document) return;
    const value = read?.result?.value;
    const favicons = Array.isArray(value) ? value.filter((icon): icon is string => typeof icon === 'string') : [];
    if (!favicons.length || (favicons.length === this.favicons.length && favicons.every((icon, index) => icon === this.favicons[index]))) return;
    this.favicons = favicons;
    this.emit('page-favicon-updated', { favicons });
  }

  /**
   * A window the page opened, taken over by a tab: what it shows now (the page may be loading already, or have moved past the address
   * it was opened with). Everything after is the same as for a page Gugu created.
   */
  async adopted(): Promise<void> {
    const info = await this.connection.send('Target.getTargetInfo', { targetId: this.targetId }).catch(() => null) as { targetInfo?: { url?: string; title?: string } } | null;
    if (this.destroyed) return;
    if (info?.targetInfo?.url) this.url = info.targetInfo.url;
    this.title = info?.targetInfo?.title ?? '';
    const ready = await this.connection.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, this.watchSession ?? undefined).catch(() => null) as { result?: { value?: unknown } } | null;
    this.loading = ready?.result?.value === 'loading';
    await this.readHistory();
    void this.readFavicons();
  }

  async interceptFileChoosers(): Promise<void> {
    if (!this.watchSession || this.destroyed) throw new Error('the task page was closed');
    await this.connection.send('Page.setInterceptFileChooserDialog', { enabled: true }, this.watchSession);
  }

  async setFileInputFiles(backendNodeId: number, files: string[]): Promise<void> {
    if (!this.watchSession || this.destroyed) throw new Error('the task page was closed');
    await this.connection.send('DOM.setFileInputFiles', { files, backendNodeId }, this.watchSession);
  }

  /** Answers the dialog Chrome is showing, whoever it was meant for; nothing to answer is not an error. */
  async answerJavaScriptDialog(accept: boolean): Promise<void> {
    if (!this.watchSession || this.destroyed) return;
    await this.connection.send('Page.handleJavaScriptDialog', { accept }, this.watchSession).catch(() => undefined);
  }

  isScreening() { return this.screening; }
  agentListening() { return this.agentPage && this.session !== null; }

  /**
   * The page as the person sees it, here or on another computer (#1607 node 5): JPEG frames whenever Chrome paints it,
   * in its CSS pixel space (@@@page-frames). On the host's own session.
   */
  async startScreen(onFrame: (frame: SessionAppPageScreenFrame) => void): Promise<void> {
    if (!this.watchSession || this.destroyed) throw new Error('the task page was closed');
    // Watched from now on, before the first picture: a dialog may be what keeps the picture from coming.
    this.watching(true);
    try { await this.capture.start(onFrame); } catch (error) { this.watching(false); throw error; }
  }

  async stopScreen(): Promise<void> {
    this.capture.stop();
    this.watching(false);
  }

  private watching(on: boolean) {
    if (this.screening === on) return;
    this.screening = on;
    this.emit('screening');
  }

  /** The person's own input on this page: they act on it directly, as on a page in their own window. */
  input(method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent' | 'Input.insertText' | 'Input.imeSetComposition', params: Record<string, unknown>): Promise<unknown> {
    if (!this.watchSession || this.destroyed) return Promise.reject(new Error('the task page was closed'));
    return this.connection.send(method, params, this.watchSession);
  }

  /**
   * @@@request-targets - `Fetch` on the page's session only sees requests from the page's own process: a frame of another
   * site (an OOPIF) and the page's service workers send theirs past it (measured on Chrome 155). Each of them is attached
   * here paused, gets `prepare` (the same `Fetch.enable`), then runs; its paused requests come out as `request-paused` with
   * its `sessionId`, answered through `requestCommand`.
   * - A dedicated worker has no `Fetch` of its own: its requests already pause on its frame's session (measured), so it is
   *   only attached for its own workers and let run.
   * - A service or shared worker serves every tab of its site, and each tab's session attaches it. Only one tab prepares
   *   it (`sharedWorkerClaims`), so a request is answered once; when that tab lets go, the next one prepares it.
   * - Every command here has a deadline: a target never stays paused on a reply that does not come.
   */
  async interceptRequestTargets(prepare: (command: (method: string, params: Record<string, unknown>) => Promise<unknown>) => Promise<void>, signal: AbortSignal): Promise<void> {
    this.prepareRequestTarget = prepare;
    await this.hostCommand('Target.setAutoAttach', REQUEST_TARGET_AUTO_ATTACH, signal);
  }

  /** A command on the session a paused request came from: the page's, or that of a frame or worker attached above. */
  requestCommand(sessionId: string | undefined, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!sessionId) return this.hostCommand(method, params);
    if (!this.requestSessions.has(sessionId)) return Promise.reject(new Error('The frame or worker that sent the request is gone'));
    return this.connection.send(method, params, sessionId, this.requestDeadline());
  }

  /** Attached sessions of this page's other processes → the target each belongs to. */
  private readonly requestSessions = new Map<string, string>();
  private readonly requestTargetsLifetime = new AbortController();
  private prepareRequestTarget?: (command: (method: string, params: Record<string, unknown>) => Promise<unknown>) => Promise<void>;

  private requestDeadline() {
    return { signal: this.requestTargetsLifetime.signal, timeoutMs: REQUEST_TARGET_COMMAND_TIMEOUT_MS };
  }

  private onRequestTarget(method: string | undefined, params: Record<string, unknown>): boolean {
    if (method === 'Target.attachedToTarget' && typeof params.sessionId === 'string') {
      const info = params.targetInfo as { targetId?: string; type?: string } | undefined;
      this.adoptRequestTarget(params.sessionId, String(info?.targetId ?? ''), info?.type);
      return true;
    }
    if (method === 'Target.detachedFromTarget' && typeof params.sessionId === 'string' && this.requestSessions.has(params.sessionId)) {
      this.releaseRequestTarget(params.sessionId);
      return true;
    }
    return false;
  }

  private onRequestSession(sessionId: string, message: CdpMessage) {
    const params = message.params ?? {};
    if (this.onRequestTarget(message.method, params)) return;
    if (message.method === 'Fetch.requestPaused') this.emit('request-paused', { ...params, sessionId });
  }

  private adoptRequestTarget(sessionId: string, targetId: string, type: string | undefined) {
    this.requestSessions.set(sessionId, targetId);
    const shared = type === 'service_worker' || type === 'shared_worker';
    let prepares = type !== 'worker';
    if (shared) {
      const claims = sharedWorkerClaims(this.connection, targetId);
      claims.push({ page: this, sessionId });
      prepares = claims.length === 1;
    }
    const send = (method: string, params: Record<string, unknown> = {}) => this.connection.send(method, params, sessionId, this.requestDeadline());
    void (async () => {
      try {
        if (prepares) await this.prepareRequestTarget?.(send);
        // Its own frames and workers in further processes, the same way.
        await send('Target.setAutoAttach', REQUEST_TARGET_AUTO_ATTACH);
      } finally {
        await send('Runtime.runIfWaitingForDebugger');
      }
    })().catch(error => this.requestTargetFailed(sessionId, error));
  }

  /** A shared worker's preparing tab let go of it: the next tab still attached to it prepares it. */
  private releaseRequestTarget(sessionId: string) {
    const targetId = this.requestSessions.get(sessionId);
    this.requestSessions.delete(sessionId);
    const byTarget = sharedWorkers.get(this.connection);
    const claims = targetId ? byTarget?.get(targetId) : undefined;
    if (!claims) return;
    const index = claims.findIndex(claim => claim.page === this && claim.sessionId === sessionId);
    if (index < 0) return;
    claims.splice(index, 1);
    if (!claims.length) { byTarget!.delete(targetId!); return; }
    if (index === 0) claims[0]!.page.prepareTakenOver(claims[0]!.sessionId);
  }

  private prepareTakenOver(sessionId: string) {
    if (!this.requestSessions.has(sessionId)) return;
    const send = (method: string, params: Record<string, unknown> = {}) => this.connection.send(method, params, sessionId, this.requestDeadline());
    void (this.prepareRequestTarget?.(send) ?? Promise.resolve()).catch(error => this.requestTargetFailed(sessionId, error));
  }

  private requestTargetFailed(sessionId: string, error: unknown) {
    // Gone while it was being prepared: nothing of it is left to serve.
    if (this.requestSessions.has(sessionId) && !this.destroyed) this.emit('request-target-error', error);
  }

  /** Watch from creation, before any lease can miss a navigation. */
  watch(signal?: AbortSignal): Promise<void> {
    if (this.watchFlight) return this.watchFlight;
    if (this.watchSession) return Promise.resolve();
    return this.watchFlight = this.attachWatch(signal).finally(() => { this.watchFlight = undefined; });
  }

  private watchFlight?: Promise<void>;

  private async attachWatch(signal?: AbortSignal): Promise<void> {
    const wait = signal && { signal, timeoutMs: 5_000, onTimeout: () => {} };
    const { sessionId } = await this.connection.send('Target.attachToTarget', { targetId: this.targetId, flatten: true }, undefined, wait) as { sessionId: string };
    if (this.destroyed) throw new Error('the task page was closed');
    this.watchSession = sessionId;
    try {
      await this.connection.send('Page.enable', {}, sessionId, wait);
      if (this.destroyed) throw new Error('the task page was closed');
      const tree = await this.connection.send('Page.getFrameTree', {}, sessionId, wait) as { frameTree: { frame: { id: string; loaderId?: string; url: string } } };
      const frame = tree.frameTree.frame;
      this.mainFrame = frame.id;
      this.captureDocument.id = frame.loaderId || 'uncommitted';
      await this.readHistory(wait);
      // @@@load-before-frame-tree - Chrome can finish the first load between Page.enable and this frame tree: its
      // frameStoppedLoading then arrives while the main frame is still unknown and is dropped, and the title stays the
      // address read before the page had one. So read the title now. (The icons need no such read: a tab asks for them
      // with announceFavicons when it starts listening.)
      void this.readTitle();
    } catch (error) {
      if (this.standalone && this.watchSession === sessionId) {
        this.watchSession = null;
        if (!this.destroyed) void this.connection.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      }
      throw error;
    }
  }

  private async readHistory(wait?: Parameters<PipeConnection['send']>[3]) {
    if (!this.watchSession || this.destroyed) return;
    const read = await this.connection.send('Page.getNavigationHistory', {}, this.watchSession, wait).catch(() => null) as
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
      case 'reload': this.reloadAsked = true; await this.connection.send('Page.reload', {}, session); return;
      case 'stop': await this.connection.send('Page.stopLoading', {}, session); return;
      case 'resize':
        if (this.standalone) await this.viewport.resize(control);
        else await this.connection.send('Emulation.setDeviceMetricsOverride',
          { width: control.width, height: control.height, deviceScaleFactor: control.scale, mobile: false }, session);
        return;
    }
  }

  private async annotate(control: Extract<SessionAppPageControl, { action: 'annotate' }>, session: string): Promise<SessionAppPageControlResult> {
    const read = await this.connection.send('Runtime.evaluate', { expression: browserAnnotationScript(control.query), returnByValue: true }, session) as { result?: { value?: BrowserAnnotationTarget }; exceptionDetails?: unknown };
    const target = read.result?.value;
    if (read.exceptionDetails || !target) throw new Error('The selected page could not be read');
    if (!control.capture) return { target };
    // The comment's picture goes to the agent: CSS pixels, as its own pictures (@@@css-pixel-picture).
    const capture = await cssPixelScreenshot((method, params = {}) => this.standalone && method === 'Page.captureScreenshot'
      ? this.captureScreenshot(params) : this.connection.send(method, params, session), { format: 'png' });
    if (!capture.data || this.url !== target.url) throw new Error('The page changed during selection');
    return { target, screenshot: `data:image/png;base64,${capture.data}` };
  }

  readonly navigationHistory = {
    getAllEntries: () => this.history.entries,
    getActiveIndex: () => this.history.index,
    // CDP cannot remove one entry. Refusing makes the shared guard revoke the lease instead (fail closed).
    removeEntryAtIndex: () => false,
  };

  /** Goes to `url`, showing its address and loading state before Chrome reports them. Settles when Chrome answers. */
  startLoading(url: string): Promise<unknown> {
    if (!this.watchSession || this.destroyed) return Promise.reject(new Error('The task browser page closed'));
    this.url = url;
    this.loading = true;
    this.changed();
    return this.connection.send('Page.navigate', { url }, this.watchSession);
  }

  isLoading() { return this.loading; }
  isLoadingMainFrame() { return this.loading; }
  isDestroyed() { return this.destroyed; }
  getTitle() { return this.title; }
  getURL() { return this.url; }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.requestTargetsLifetime.abort(new Error('The page closed'));
    for (const sessionId of [...this.requestSessions.keys()]) this.releaseRequestTarget(sessionId);
    this.windows.dispose();
    this.capture.stop();
    this.screening = false;
    this.captureDocument.controller.abort(new Error('The page closed'));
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

export function sessionBrowserArguments(profile: string, userAgent: string, root: boolean, policy?: StandaloneBrowserLaunchPolicy): string[] {
  return [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, `--user-agent=${userAgent}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    ...standaloneBrowserLaunchFlags(policy),
    ...(root ? ['--no-sandbox'] : []),
    'about:blank',
  ];
}

/** A task page as another computer watches and drives it. */
export interface SessionAppPageScreenTarget {
  readonly serializedScreenClose?: boolean;
  hostCommand?(method: string, params: Record<string, unknown>): Promise<unknown>;
  setZoomFactor?(factor: number): Promise<void>;
  sized?(): Promise<void>;
  feedback?: import('@shared/browser-page-feedback').BrowserPageFeedback;
  startScreen(onFrame: (frame: SessionAppPageScreenFrame) => void): Promise<void>;
  stopScreen(): Promise<void>;
  input(method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent' | 'Input.insertText' | 'Input.imeSetComposition', params: Record<string, unknown>): Promise<unknown>;
  state(): SessionAppPageState;
  control(control: SessionAppPageControl): Promise<SessionAppPageControlResult>;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
  on(event: 'state', listener: () => void): unknown;
  off(event: 'state', listener: () => void): unknown;
}

export interface ServerSessionBrowser {
  /**
   * This task's page (opened at `url` the first time), as the shared page protocol's contents. A tab opened for a window a page
   * opened passes that window's id (`popup`, from 'window-open') to adopt it without issuing a second navigation.
   */
  pageFor(sessionId: string, url: string | undefined, signal: AbortSignal, popup?: string): Promise<SessionAppPageContents>;
  /** The task's page if it has one already; watching never opens one. */
  existingPage(sessionId: string): Promise<SessionAppPageScreenTarget | null>;
  /** The task ended: close its page. */
  closeSession(sessionId: string): Promise<void>;
  /** A password login in a private context (server-private-login.ts); on success the task's page opens the site. */
  privateLogin(sessionId: string, input: Omit<PrivateLoginInput, 'website'>): Promise<{ status: PrivateLoginStatus; cookies: number }>;
  browserCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  dispose(): Promise<void>;
}

type RunningSessionBrowser = { process: ChildProcess; connection: PipeConnection };
type OwnedStandaloneTarget = { target: PageTarget; connection: PipeConnection; closing?: Promise<void> };
type PageSource = { connection?: PipeConnection; published?: PageTarget };
type PageOpening = { source: PageSource; ready: Promise<PageTarget> };

function tracedStderrTail(stderr: string, clipped: boolean): string {
  // The first retained line may start inside a URL, path, or credential.
  const newline = stderr.indexOf('\n');
  const complete = clipped ? (newline < 0 ? '' : stderr.slice(newline + 1)) : stderr;
  return redactAll(stripVTControlCharacters(complete)
    .replace(/(\b(?:INFO|WARNING|ERROR|FATAL):)[^\]\r\n]*[\\/][^\]\r\n]+?(?=:\d+\])/g, '$1[REDACTED_PATH]')
    .replace(/\b(?:data|file|javascript|view-source):(?=\S)[^\r\n]*/gi, '[REDACTED_URL]')
    .replace(/(?:\b[a-z][a-z\d+.-]*:\/\/|\b(?:about|blob|mailto):|\bwww\.)[^\s<>"'\x60]+/gi, '[REDACTED_URL]')
    .replace(/(\b(?:set-cookie|cookie)["']?\s*[:=])[^\r\n]*/gi, '$1 [REDACTED]')
    // Chromium can print unquoted paths with spaces. Keep the diagnostic prefix only.
    .replace(/(^|[ \t"'=:()[\]{},;<>|])(?:[a-z]:[\\/]|~?[\\/]|[^\\/\s"'()[\]{},;<>|=:]+[\\/])[^\r\n]*/gim, '$1[REDACTED_PATH]'))
    .trim().slice(-500);
}

async function waitForBrowserWork<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([work, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

export function createServerSessionBrowser(options: {
  binary: () => string | null;
  profile: string;
  /** Only this option selects the desktop standalone engine. */
  standalone?: {
    /** Already verified by the installation service. */
    executable: { path: string; version: string };
    credentialStore?: 'mock-keychain';
    automationControlled?: false;
    deviceScaleFactor?: number;
    /** Opaque desktop profile identifier for lifecycle logs. Never a URL or profile path. */
    traceProfile?: string;
    /** Browser-scoped CDP events are forwarded to the host; transport does not choose policy. */
    connected?(connection: PipeConnection): Promise<void>;
    preparePage?(id: string, page: PageTarget, signal: AbortSignal): Promise<void>;
    onBrowserEvent?: (event: CdpMessage) => void;
    onBrowserClosed?: (error: Error) => void;
    /**
     * Pages went away without being asked to: Chrome itself crashed or was killed (all its pages), or one page's renderer
     * crashed (that page). The ids of those pages.
     */
    onBrowserCrashed?: (pageIds: string[]) => void;
  };
  /** Stands in for starting Chrome, for tests that play the browser themselves. */
  spawn?: () => { process: ChildProcess; connection: PipeConnection };
  log: { info(message: string, fields?: object): void; warn(message: string, fields?: object): void };
}): ServerSessionBrowser {
  const desktop = options.standalone;
  const standalone = desktop !== undefined;
  let starting: Promise<RunningSessionBrowser> | null = null;
  let stopping: Promise<void> | null = null;
  let spawning: Promise<RunningSessionBrowser & { userAgent?: string }> | null = null;
  let owner: { child: ChildProcess; exited: boolean } | null = null;
  const trace = (event: string, fields: object) => {
    if (desktop?.traceProfile) options.log.info('Standalone Chromium lifecycle', { profile: desktop.traceProfile, event, ...fields });
  };
  const pages = new Map<string, PageOpening>();
  // Ownership starts at Target creation, before Page.enable or page readiness can block.
  const ownedTargets = new Map<string, OwnedStandaloneTarget>();
  async function spawnChrome(signal?: AbortSignal) {
    const binary = desktop?.executable.path ?? options.binary();
    if (!binary) throw new Error('Opening web pages on this server needs Chrome or Chromium (GUGU_APP_BROWSER_CHROME selects it)');
    const version = desktop?.executable.version ?? (await promisify(execFile)(binary, ['--version'], { timeout: 15_000 })).stdout;
    const userAgent = sessionBrowserUserAgent(version);
    await mkdir(options.profile, { recursive: true });
    signal?.throwIfAborted();
    const child = spawn(binary, sessionBrowserArguments(options.profile, userAgent, process.getuid?.() === 0, desktop), {
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
      ...(standalone && process.platform !== 'win32' ? { detached: true } : {}),
    });
    let stderr = '';
    let stderrClipped = false;
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      const text = stderr + chunk;
      if (text.length > 2000) stderrClipped = true;
      stderr = text.slice(-2000);
    });
    const connection = new PipeConnection(child.stdio[3] as Writable, child.stdio[4] as Readable,
      desktop?.traceProfile ? (event, fields) => trace(event, { pid: child.pid, ...fields }) : undefined);
    // A failed spawn or a broken pipe ends this browser, never the host process.
    onErrorEvents([child, child.stderr, child.stdio[3] as Writable, child.stdio[4] as Readable], (error) => {
      connection.fail(new Error(`the task browser failed: ${error.message}`));
      options.log.warn('Task browser failed', { error: error.message });
    });
    child.once('exit', (code, signal) => {
      connection.fail(new Error(`the task browser exited (${signal ?? code})`));
      if (desktop?.traceProfile) trace('exit', { pid: child.pid, code, signal, stderr: tracedStderrTail(stderr, stderrClipped) });
      else options.log.warn('Task browser exited', { code, signal,
        stderr: standalone ? tracedStderrTail(stderr, stderrClipped) : stderr.trim().slice(-500) });
    });
    return { process: child, connection, userAgent };
  }

  function spawnOwnedChrome(signal?: AbortSignal): Promise<RunningSessionBrowser & { userAgent?: string }> {
    return spawning ??= Promise.resolve().then(async () => {
      signal?.throwIfAborted();
      const created = options.spawn ? options.spawn() : await spawnChrome(signal);
      const ownership = { child: created.process, exited: false };
      owner = ownership;
      // This listener outlives a failed stop attempt. Only this specific child's exit clears the block.
      ownership.child.once('exit', () => {
        ownership.exited = true;
        const flight = stopping;
        if (owner === ownership && flight) void flight.catch(() => releaseStop(flight));
      });
      return created;
    });
  }

  async function launch(signal?: AbortSignal) {
    const { process: child, connection, userAgent } = standalone ? await spawnOwnedChrome(signal)
      : options.spawn ? { ...options.spawn(), userAgent: undefined } : await spawnChrome();
    const running = { process: child, connection };
    if (desktop?.onBrowserEvent) connection.on('event', desktop.onBrowserEvent);
    connection.once('closed', (error: Error) => {
      if (standalone && owner?.child !== child) return;
      // Nobody began stopping it: Chrome went away on its own.
      const crashed = standalone && !stopping;
      // A pipe can break before Chrome exits. The profile remains reserved until the owned child exits.
      if (standalone) void beginStop(running).catch(error => options.log.warn('Task browser shutdown failed', { error: String(error) }));
      else starting = null;
      const gone: string[] = [];
      for (const [id, page] of pages) {
        if (standalone && page.source.connection !== connection) continue;
        pages.delete(id);
        gone.push(id);
        void page.ready.then((target) => target.destroy(), () => {});
      }
      desktop?.onBrowserClosed?.(error);
      if (crashed) desktop?.onBrowserCrashed?.(gone);
    });
    // @@@renderer-crash - one tab's renderer died (out of memory, killed by the system) while Chrome lives on: Chrome
    // keeps the target, frozen on its last frame. It is closed and forgotten here, and reported like a Chrome that went
    // away, so the tab says so and its next open starts a fresh page at its address.
    if (standalone) connection.on('event', (message: CdpMessage) => {
      if (message.method !== 'Target.targetCrashed' || message.sessionId) return;
      for (const [id, page] of pages) {
        const target = page.source.published;
        if (page.source.connection !== connection || !target || target.targetId !== message.params?.targetId) continue;
        // Forgotten first: an open that comes before the close finishes makes a new page (closing this one before it).
        pages.delete(id);
        void closeStandalonePage(id).catch(error => options.log.warn('Could not close a crashed page', { error: String(error) }));
        desktop?.onBrowserCrashed?.([id]);
      }
    });
    try {
      await connection.send('Target.setDiscoverTargets', { discover: true });
      await desktop?.connected?.(connection);
    } catch (error) {
      if (standalone && owner?.child === child) {
        void beginStop(running).catch(error => options.log.warn('Task browser shutdown failed', { error: String(error) }));
      } else if (!standalone) starting = null;
      throw error;
    }
    if (standalone && (owner?.child !== child || stopping)) throw new Error('The standalone browser is closing');
    options.log.info('Task browser started', { pid: child.pid, userAgent });
    return running;
  }

  async function browser(signal?: AbortSignal) {
    if (stopping) await waitForBrowserWork(stopping, signal);
    signal?.throwIfAborted();
    if (!starting) {
      const flight = launch(signal);
      starting = flight;
      void flight.catch(() => {
        if (starting !== flight || stopping) return;
        starting = null;
        if (!owner) spawning = null;
      });
    }
    return waitForBrowserWork(starting, signal);
  }

  function releaseStop(flight: Promise<void>) {
    if (stopping !== flight) return;
    for (const { target } of ownedTargets.values()) target.destroy();
    ownedTargets.clear();
    starting = null;
    spawning = null;
    owner = null;
    stopping = null;
  }

  function beginStop(running?: RunningSessionBrowser) {
    if (stopping) return stopping;
    const flight = stop(running);
    stopping = flight;
    void flight.then(() => releaseStop(flight), () => {
      if (owner?.exited) releaseStop(flight);
    });
    return flight;
  }

  async function stop(running?: RunningSessionBrowser) {
    // A failed CDP discovery is not proof of exit. Wait for the separate spawn, not readiness.
    const launchProcess = standalone ? spawning : starting;
    running = await (running ?? launchProcess?.catch(() => undefined));
    if (!running) return;
    const child = running.process;
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    // Chrome may exit without acknowledging Browser.close. Only the child exit releases the profile.
    const pid = child.pid;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let exited: () => void = () => {};
    let forced: Promise<unknown> | undefined;
    const exit = new Promise<void>((resolve, reject) => {
      exited = resolve;
      child.once('exit', exited);
      timer = setTimeout(() => {
        trace('exit-deadline', { pid });
        forced = forceStop(child, pid).catch(error => {
          if (child.exitCode === null && child.signalCode === null) throw error;
        });
        void forced.catch(reject);
      }, 5_000);
    });
    try {
      trace('exit-requested', { pid });
      void running.connection.send('Browser.close').catch(() => {});
      await exit;
      await forced;
    } finally {
      clearTimeout(timer);
      child.off('exit', exited);
    }
  }

  async function forceStop(child: ChildProcess, pid: number): Promise<void> {
    if (!standalone) { child.kill('SIGKILL'); return; }
    if (process.platform === 'win32') {
      await promisify(execFile)(windowsSystemProgram('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { timeout: 5_000 });
      return;
    }
    try { process.kill(-pid, 'SIGKILL'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }

  function trackTarget(sessionId: string, target: PageTarget, connection: PipeConnection): OwnedStandaloneTarget {
    const owned: OwnedStandaloneTarget = { target, connection };
    ownedTargets.set(sessionId, owned);
    target.once('destroyed', () => {
      if (!stopping && ownedTargets.get(sessionId) === owned) ownedTargets.delete(sessionId);
    });
    return owned;
  }

  function closeOwnedTarget(owned: OwnedStandaloneTarget): Promise<void> {
    return owned.closing ??= Promise.resolve().then(async () => {
      if (stopping) { await stopping; return; }
      if (!owned.target.isDestroyed()) await closeStandaloneTarget(owned.target, owned.connection);
    }).finally(() => { owned.closing = undefined; });
  }

  async function open(
    sessionId: string, source: PageSource, url: string | undefined, popup: string | undefined, signal?: AbortSignal,
  ): Promise<PageTarget> {
    const running = await browser(signal);
    const { connection } = running;
    source.connection = connection;
    const previous = ownedTargets.get(sessionId);
    if (previous) await waitForBrowserWork(closeOwnedTarget(previous), signal);
    signal?.throwIfAborted();
    const address = url ?? 'about:blank';
    const { targetId } = popup ? { targetId: popup }
      : await connection.send('Target.createTarget', { url: desktop?.preparePage ? 'about:blank' : address }) as { targetId: string };
    if (standalone && owner?.child !== running.process) throw new Error('The standalone browser has exited');
    const target = new PageTarget(connection, targetId, standalone);
    target.url = desktop?.preparePage && !popup ? 'about:blank' : address;
    target.on('screen-error', error => options.log.warn('Could not capture the task browser page', { error: String(error) }));
    target.on('capture-timeout', details => options.log.warn('Task browser frame capture timed out', details));
    const owned = standalone ? trackTarget(sessionId, target, connection) : undefined;
    try {
      signal?.throwIfAborted();
      await target.watch(signal);
      signal?.throwIfAborted();
      if (popup) { await waitForBrowserWork(target.adopted(), signal); target.adoptedWindow = windowPauser(connection, options.log).takeLoginPopup(popup); }
      if (desktop?.preparePage && !sessionId.startsWith('profile-data:')) {
        await desktop.preparePage(sessionId, target, signal!);
        signal?.throwIfAborted();
        // Chrome answers Page.navigate once the server starts its response; the tab is watched (and pictured) from now on,
        // as a browser shows a new tab while its first page loads. A refused address shows Chrome's error page.
        if (!popup && address !== 'about:blank') {
          void target.startLoading(address).catch((error: unknown) => { if (!target.isDestroyed()) options.log.warn('Could not open the address in the new tab', { error: String(error) }); });
        }
      }
    } catch (error) {
      if (owned) await closeOwnedTarget(owned);
      else target.destroy();
      throw error;
    }
    target.once('destroyed', () => {
      if (pages.get(sessionId)?.source === source) pages.delete(sessionId);
    });
    source.published = target;
    return target;
  }

  async function closeStandaloneTarget(target: PageTarget, connection: PipeConnection): Promise<void> {
    const deadline = AbortSignal.timeout(5_000);
    let listener!: () => void;
    const destroyed = new Promise<void>(resolve => {
      listener = resolve;
      target.once('destroyed', listener);
    });
    target.expectClose();
    try {
      try {
        await connection.send('Target.closeTarget', { targetId: target.targetId }, undefined,
          { signal: deadline, timeoutMs: 5_000, onTimeout: () => {} });
      } catch (error) {
        if (stopping) { await stopping; return; }
        if (!target.isDestroyed()) throw error;
      }
      // A successful CDP reply only accepts the request; a beforeunload dialog can leave the page alive.
      if (!target.isDestroyed()) await waitForBrowserWork(destroyed, deadline);
      if (stopping) await stopping;
    } finally {
      target.off('destroyed', listener);
      target.expectClose(false);
    }
  }

  async function closeStandalonePage(sessionId: string): Promise<void> {
    const opening = pages.get(sessionId);
    if (!ownedTargets.has(sessionId) && opening) {
      // Target.createTarget might not have returned an ID yet. A timeout leaves ownership intact.
      await waitForBrowserWork(opening.ready.catch(() => null), AbortSignal.timeout(5_000));
    }
    if (stopping) await stopping;
    const owned = ownedTargets.get(sessionId);
    if (owned) await closeOwnedTarget(owned);
    if (pages.get(sessionId) === opening) pages.delete(sessionId);
  }

  return {
    async pageFor(sessionId, url, signal, popup) {
      signal.throwIfAborted();
      const cancellable = standalone ? signal : undefined;
      let page = pages.get(sessionId);
      if (!page) {
        const source: PageSource = {};
        const ready = open(sessionId, source, url, popup, cancellable);
        page = { source, ready };
        pages.set(sessionId, page);
        void ready.catch(() => { if (pages.get(sessionId)?.ready === ready) pages.delete(sessionId); });
      }
      const target = await waitForBrowserWork(page.ready, cancellable);
      signal.throwIfAborted();
      if (target.isDestroyed()) {
        if (pages.get(sessionId) === page) pages.delete(sessionId);
        if (popup) throw new Error('The browser popup closed before it could be opened');
        return this.pageFor(sessionId, url, signal, popup);
      }
      if (standalone) await waitForBrowserWork(target.watch(signal), signal);
      signal.throwIfAborted();
      return target;
    },
    async existingPage(sessionId) {
      const opening = pages.get(sessionId);
      const target = standalone ? opening?.source.published : await opening?.ready.catch(() => null);
      return target && !target.isDestroyed() ? target : null;
    },
    async closeSession(sessionId) {
      if (standalone) return closeStandalonePage(sessionId);
      const page = pages.get(sessionId);
      pages.delete(sessionId);
      const target = await page?.ready.catch(() => null);
      if (!target || target.isDestroyed()) return;
      const running = await starting?.catch(() => null);
      target.expectClose();
      await running?.connection.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
      target.destroy();
    },
    async privateLogin(sessionId, input) {
      const { connection } = await browser();
      const outcome = await runPrivateLogin((method, params, session) => connection.send(method, params, session), connection, input);
      if (outcome.status === 'submitted_unconfirmed') {
        const page = await this.existingPage(sessionId) as PageTarget | null;
        await page?.control({ action: 'navigate', url: input.origin }).catch(() => {});
      }
      return outcome;
    },
    async browserCommand(method, params) {
      return (await browser()).connection.send(method, params);
    },
    dispose: beginStop,
  };
}
