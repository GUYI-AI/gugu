import { injectInput } from '../../../../foundation/person-input';
import { isAbsolute } from 'node:path';
import { requireAgentFileTreeAccess } from '@gugu/core/local/state/agentFileBoundary';
import { isSupportedBrowserNavigationUrl } from './browser-navigation';
import { pageNetworkEvent } from './page-network-events';
import { cssPixelScreenshot } from './css-pixel-screenshot';
import { pageNavigationAccess } from './page-navigation-access';
import { pageProtocolMaintenance, pageTreeHasFrame } from './page-protocol-maintenance';
import { endDebuggerBorrow, isDebuggerBorrowed } from './page-debugger';

type PageEvent = (method: string, params: Record<string, unknown>, sessionId?: string) => void;
type PageProtocolOptions = {
  ready?: Promise<void>;
  /** What the page may show while it is held; by default a page a browser tab opens. */
  allows?: (url: string) => boolean;
  /** Owning connection lifetime. Individual commands take their own signal in send(). */
  signal?: AbortSignal;
  capture?: (params: Record<string, unknown>) => Promise<unknown>;
  /** Called only once native dispatch has happened; used for this lease's held-input teardown. */
  sent?: (method: string, params: Record<string, unknown>, sessionId: string | undefined, native: Promise<unknown>, signal?: AbortSignal) => void;
};

// Explicitly page-scoped operations used by the task-page driver. New CDP methods are denied
// until reviewed; cookie/storage/Fetch/IO/browser-wide commands must not inherit this permission.
const PAGE_METHODS = new Set(`
  Runtime.enable Runtime.disable Runtime.evaluate Runtime.callFunctionOn Runtime.getProperties
  Runtime.releaseObject Runtime.releaseObjectGroup Runtime.runIfWaitingForDebugger
  Runtime.addBinding Runtime.removeBinding Runtime.getIsolateId
  DOM.focus
  Page.enable Page.disable Page.getFrameTree Page.getLayoutMetrics Page.navigate Page.reload
  Page.getNavigationHistory Page.navigateToHistoryEntry Page.stopLoading Page.captureScreenshot
  Page.createIsolatedWorld Page.addScriptToEvaluateOnNewDocument Page.removeScriptToEvaluateOnNewDocument
  Page.setLifecycleEventsEnabled Page.handleJavaScriptDialog Page.setInterceptFileChooserDialog
  DOM.enable DOM.disable DOM.getDocument DOM.describeNode DOM.resolveNode DOM.requestNode
  DOM.querySelector DOM.querySelectorAll DOM.getBoxModel DOM.getContentQuads DOM.getOuterHTML
  DOM.scrollIntoViewIfNeeded DOM.setFileInputFiles DOM.getFrameOwner
  Accessibility.enable Accessibility.disable Accessibility.getFullAXTree Accessibility.getPartialAXTree
  Input.dispatchKeyEvent Input.dispatchMouseEvent Input.dispatchTouchEvent Input.insertText Input.imeSetComposition
  Input.setInterceptDrags Input.dispatchDragEvent
  Emulation.setFocusEmulationEnabled Emulation.setDeviceMetricsOverride Emulation.clearDeviceMetricsOverride
  Emulation.setTouchEmulationEnabled Emulation.setEmulatedMedia Emulation.setDefaultBackgroundColorOverride
  Network.enable Network.disable Network.setCacheDisabled Network.getResponseBody Network.getRequestPostData
  Log.enable Log.disable Performance.enable Performance.disable Performance.getMetrics
`.trim().split(/\s+/));

/** An event's listener, as Node's emitters take one: each event has its own arguments. */
type Listener = Parameters<NodeJS.EventEmitter['on']>[1];

/**
 * What a lease needs of a page: Electron's `WebContents`, or a page of a Gugu server's own browser (`PageTarget`,
 * server-session-browser.ts), which has these and no more.
 */
export interface LeasablePage {
  readonly debugger: {
    attach(protocolVersion?: string): void;
    detach(): void;
    isAttached(): boolean;
    sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
    on(event: string, listener: Listener): unknown;
    removeListener(event: string, listener: Listener): unknown;
  };
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
  /** 'destroyed', the navigation events the shared guard watches and, of an Electron page, what its console says. */
  on(event: string, listener: Listener): unknown;
  removeListener(event: string, listener: Listener): unknown;
  getTitle(): string;
  getURL(): string;
  isLoading(): boolean;
  isLoadingMainFrame(): boolean;
  readonly navigationHistory: { getAllEntries(): { url: string }[]; getActiveIndex(): number; removeEntryAtIndex(index: number): boolean };
}

/** A host-selected page, borrowed without owning its partition or presentation. */
export interface PageProtocol {
  readonly attached: boolean;
  send(method: string, params?: Record<string, unknown>, sessionId?: string, signal?: AbortSignal): Promise<unknown>;
  maintain?(method: string, params?: Record<string, unknown>, sessionId?: string, signal?: AbortSignal): Promise<unknown>;
  onMessage(listener: PageEvent): () => void;
  onClose(listener: (reason: string) => void): () => void;
  close(reason?: string): void;
}

/**
 * Raw page protocol for App control. The host selects the contents before calling this function;
 * there is no contents-id lookup, target enumeration, Playwright adapter or browser tool here.
 * Closing/cancelling a lease releases its debugger, never the person's page or site login.
 */
export function createPageProtocol(contents: LeasablePage, options: PageProtocolOptions = {}): PageProtocol {
  if (contents.isDestroyed()) throw new Error('the browser tab was closed');
  const debuggerApi = contents.debugger;
  const lifetime = new AbortController();
  const messages = new Set<PageEvent>();
  const closures = new Set<(reason: string) => void>();
  const children = new Map<string, string | undefined>();
  let attached = false;
  let closed: string | undefined;
  let attaching: Promise<void> | undefined;
  const allows = options.allows ?? isSupportedBrowserNavigationUrl;
  const navigation = pageNavigationAccess(contents, reason => close(reason), allows);

  const assertLive = () => {
    if (closed || contents.isDestroyed()) throw new Error(closed ?? 'the browser tab was closed');
    if (contents.isDestroyed()) throw new Error('the browser tab was closed');
    options.signal?.throwIfAborted();
    navigation.assertCurrent();
  };
  const bounded = <T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
    const signals = [lifetime.signal, ...(signal ? [signal] : [])];
    const done = () => { signals.forEach(value => value.removeEventListener('abort', abort)); };
    const abort = () => { done(); reject(signals.find(value => value.aborted)?.reason); };
    // Always observe the native result, including cancellation after dispatch. It is never replayed.
    operation.then(value => { done(); resolve(value); }, (error: unknown) => { done(); reject(error); });
    if (signals.some(value => value.aborted)) abort();
    else signals.forEach(value => value.addEventListener('abort', abort, { once: true }));
  });
  const ready = options.ready ?? Promise.resolve();
  void ready.catch(() => {});

  function ensureAttached(): Promise<void> {
    attaching ??= bounded(ready).then(async () => {
      assertLive();
      if (debuggerApi.isAttached() && !isDebuggerBorrowed(debuggerApi)) throw new Error('the page debugger is already in use');
      await navigation.waitForIdle(lifetime.signal);
      assertLive();
      endDebuggerBorrow(debuggerApi);
      if (debuggerApi.isAttached()) throw new Error('the page debugger is already in use');
      navigation.prepare();
      // Native attach can emit synchronously, before the first command is sent.
      attached = true;
      try { debuggerApi.attach('1.3'); }
      catch (error) { attached = false; throw error; }
    });
    return attaching;
  }

  function onMessage(_event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) {
    if (closed || !attached || (sessionId && !children.has(sessionId))) return;
    if (method === 'Page.frameStartedNavigating' && typeof params.url === 'string' && !allows(params.url)) return;
    try { assertLive(); }
    catch (error) { close(error instanceof Error ? error.message : String(error)); return; }
    if (method === 'Target.attachedToTarget') {
      const target = params.targetInfo as { type?: unknown } | undefined;
      // Related service/shared workers can serve OTHER pages in this partition and see
      // their request bodies. Never make such a session addressable by this page lease.
      // The native filter below prevents attachment; this is a fail-closed backstop.
      if (target?.type !== 'iframe' || typeof params.sessionId !== 'string') {
        close('page protocol: unexpected related target');
        return;
      }
      children.set(params.sessionId, sessionId);
    }
    if (method === 'Target.detachedFromTarget' && typeof params.sessionId === 'string') {
      const remove = (id: string) => {
        for (const [child, parent] of children) if (parent === id) remove(child);
        children.delete(id);
      };
      remove(params.sessionId);
    }
    // The pictures of a viewer on another computer (@@@page-frames): no driver starts a screencast or wants its frames.
    if (method === 'Page.screencastFrame' || method === 'Page.screencastVisibilityChanged') return;
    const visible = pageNetworkEvent(method, params);
    for (const listener of messages) listener(method, visible, sessionId);
  }
  // Before this connection attached, a detach is someone else's: a borrowed attachment ending.
  const onDetach = (_event: unknown, reason: string) => { if (attached) close(`debugger detached: ${reason}`); };
  const onDestroyed = () => close('the browser tab was closed');
  const onAbort = () => close('the browser connection was cancelled');

  function close(reason = 'the browser connection was closed') {
    if (closed) return;
    closed = reason;
    lifetime.abort(new Error(reason));
    navigation.dispose();
    options.signal?.removeEventListener('abort', onAbort);
    debuggerApi.removeListener('message', onMessage);
    debuggerApi.removeListener('detach', onDetach);
    contents.removeListener('destroyed', onDestroyed);
    if (attached && !contents.isDestroyed() && debuggerApi.isAttached()) {
      try { debuggerApi.detach(); } catch { /* Native destruction may have won the race. */ }
    }
    attached = false;
    children.clear();
    messages.clear();
    for (const listener of closures) listener(reason);
    closures.clear();
  }

  debuggerApi.on('message', onMessage);
  debuggerApi.on('detach', onDetach);
  contents.once('destroyed', onDestroyed);
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener('abort', onAbort, { once: true });

  const protocol: PageProtocol = {
    get attached() { return attached; },
    async maintain(method, params = {}, sessionId, signal) {
      if (!pageProtocolMaintenance(method, params)) throw new Error('This command is not connection maintenance');
      if (method === 'Page.createIsolatedWorld') {
        const result = await protocol.send('Page.getFrameTree', {}, sessionId, signal) as { frameTree?: unknown };
        if (!pageTreeHasFrame(result?.frameTree, params.frameId)) throw new Error('Unknown frame in this page connection');
      }
      return protocol.send(method, params, sessionId, signal);
    },
    async send(method, params: Record<string, unknown> & { files?: unknown[] } = {}, sessionId, signal) {
      signal?.throwIfAborted();
      assertLive();
      if (sessionId && !children.has(sessionId)) throw new Error('unknown page session');
      const targetCommand = method === 'Target.getTargetInfo' && !Object.hasOwn(params, 'targetId')
        || method === 'Target.setAutoAttach' && params.flatten === true && typeof params.autoAttach === 'boolean'
        || method === 'Target.detachFromTarget' && typeof params.sessionId === 'string' && children.has(params.sessionId);
      if ((!PAGE_METHODS.has(method) && !targetCommand) || method.startsWith('Target.') && Object.hasOwn(params, 'targetId')) {
        throw new Error(`page protocol: ${method} is not available (this connection drives one tab)`);
      }
      if (method === 'Page.navigate' && (typeof params.url !== 'string' || !allows(params.url))) {
        throw new Error('page protocol: unsupported navigation URL');
      }
      if (method === 'Input.dispatchDragEvent' && [params.files, (params.data as { files?: unknown } | undefined)?.files].some(files => Array.isArray(files) && files.length > 0)) {
        throw new Error('page protocol: dragging local files is not available');
      }
      if (method === 'DOM.setFileInputFiles' && Array.isArray(params.files)) {
        for (const file of params.files) {
          if (typeof file !== 'string' || !isAbsolute(file)) throw new Error('page protocol: invalid upload path');
          await requireAgentFileTreeAccess(file, { followLinks: true });
        }
      }
      await bounded(ready, signal);
      assertLive();
      signal?.throwIfAborted();
      if (sessionId && !children.has(sessionId)) throw new Error('unknown page session');
      await bounded(ensureAttached(), signal);
      assertLive();
      signal?.throwIfAborted();
      if (method === 'Page.navigateToHistoryEntry') {
        const history = await bounded(debuggerApi.sendCommand('Page.getNavigationHistory', {}, sessionId), signal) as {
          entries: Array<{ id: number; url: string }>;
        };
        const entry = history.entries.find(value => value.id === params.entryId);
        if (!entry || !allows(entry.url)) throw new Error('page protocol: unsupported navigation history URL');
        assertLive();
        signal?.throwIfAborted();
        if (sessionId && !children.has(sessionId)) throw new Error('unknown page session');
      }
      // Filter BEFORE native dispatch, including recursively attached OOPIF sessions.
      // Dropping worker events afterwards would leave an actual debugger on the worker.
      const nativeParams = method === 'Target.setAutoAttach' ? {
        autoAttach: params.autoAttach, flatten: true,
        waitForDebuggerOnStart: params.waitForDebuggerOnStart === true,
        filter: [{ type: 'iframe', exclude: false }, { exclude: true }],
      } : params;
      // The agent's picture of the page is in CSS pixels on any display (@@@css-pixel-picture).
      const native = method === 'Page.captureScreenshot' && !sessionId
        ? cssPixelScreenshot((name, values = {}) => name === 'Page.captureScreenshot' && options.capture
          ? options.capture(values) : debuggerApi.sendCommand(name, values), params)
        : injectInput(() => debuggerApi.sendCommand(method, nativeParams, sessionId));
      options.sent?.(method, params, sessionId, native, signal);
      return bounded(native, signal);
    },
    onMessage(listener) {
      if (!closed) {
        messages.add(listener);
        void ensureAttached().catch((error: unknown) => close(error instanceof Error ? error.message : String(error)));
      }
      return () => { messages.delete(listener); };
    },
    onClose(listener) {
      if (closed) listener(closed);
      else closures.add(listener);
      return () => { closures.delete(listener); };
    },
    close,
  };
  return protocol;
}
