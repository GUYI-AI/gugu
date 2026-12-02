import { isAbsolute } from 'node:path';
import { requireAgentFileTreeAccess } from '@gugu/core/local/state/agentFileBoundary';
import type { WebContents } from 'electron';
import { isSupportedBrowserNavigationUrl } from './browser-navigation';
import { pageNetworkEvent } from './page-network-events';
import { pageNavigationAccess } from './page-navigation-access';
import { pageProtocolMaintenance, pageTreeHasFrame } from './page-protocol-maintenance';

type PageEvent = (method: string, params: Record<string, unknown>, sessionId?: string) => void;
type PageProtocolOptions = {
  ready?: Promise<void>;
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

/** A host-selected page, borrowed without owning its partition or presentation. */
export interface PageProtocol {
  readonly attached: boolean;
  send(method: string, params?: Record<string, unknown>, sessionId?: string, signal?: AbortSignal): Promise<unknown>;
  maintain?(method: string, params?: Record<string, unknown>, sessionId?: string, signal?: AbortSignal): Promise<unknown>;
  onMessage(listener: PageEvent): () => void;
  onClose(listener: (reason: string) => void): () => void;
  close(reason?: string): void;
}

type ChildPageSessions = Map<string, string | undefined>;
type PageCommandParams = Record<string, unknown> & { files?: unknown[] };
type BoundPageOperation = <T>(operation: Promise<T>, signal?: AbortSignal) => Promise<T>;

function boundPageOperation<T>(lifetime: AbortSignal, operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const signals = [lifetime, ...(signal ? [signal] : [])];
    const done = () => { signals.forEach(value => value.removeEventListener('abort', abort)); };
    const abort = () => { done(); reject(signals.find(value => value.aborted)?.reason); };
    // Always observe the native result, including cancellation after dispatch. It is never replayed.
    operation.then(value => { done(); resolve(value); }, (error: unknown) => { done(); reject(error); });
    if (signals.some(value => value.aborted)) abort();
    else signals.forEach(value => value.addEventListener('abort', abort, { once: true }));
  });
}

async function attachPageDebugger(
  debuggerApi: WebContents['debugger'],
  navigation: ReturnType<typeof pageNavigationAccess>,
  lifetime: AbortSignal,
  assertLive: () => void,
  setAttached: (attached: boolean) => void,
): Promise<void> {
  assertLive();
  if (debuggerApi.isAttached()) throw new Error('the page debugger is already in use');
  await navigation.waitForIdle(lifetime);
  assertLive();
  if (debuggerApi.isAttached()) throw new Error('the page debugger is already in use');
  navigation.prepare();
  // Native attach can emit synchronously, before the first command is sent.
  setAttached(true);
  try { debuggerApi.attach('1.3'); }
  catch (error) { setAttached(false); throw error; }
}

function removePageChild(children: ChildPageSessions, id: string): void {
  for (const [child, parent] of children) if (parent === id) removePageChild(children, child);
  children.delete(id);
}

function publishPageMessage(
  method: string,
  params: Record<string, unknown>,
  sessionId: string | undefined,
  active: boolean,
  children: ChildPageSessions,
  messages: Set<PageEvent>,
  assertLive: () => void,
  close: (reason: string) => void,
): void {
  if (!active || (sessionId && !children.has(sessionId))) return;
  if (method === 'Page.frameStartedNavigating' && typeof params.url === 'string' && !isSupportedBrowserNavigationUrl(params.url)) return;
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
    removePageChild(children, params.sessionId);
  }
  const visible = pageNetworkEvent(method, params);
  for (const listener of messages) listener(method, visible, sessionId);
}

function detachPageDebugger(contents: WebContents, debuggerApi: WebContents['debugger'], attached: boolean): void {
  if (attached && !contents.isDestroyed() && debuggerApi.isAttached()) {
    try { debuggerApi.detach(); } catch { /* Native destruction may have won the race. */ }
  }
}

function assertPageSession(children: ChildPageSessions, sessionId: string | undefined): void {
  if (sessionId && !children.has(sessionId)) throw new Error('unknown page session');
}

function assertPageCommand(method: string, params: PageCommandParams, children: ChildPageSessions): void {
  const targetCommand = method === 'Target.getTargetInfo' && !Object.hasOwn(params, 'targetId')
    || method === 'Target.setAutoAttach' && params.flatten === true && typeof params.autoAttach === 'boolean'
    || method === 'Target.detachFromTarget' && typeof params.sessionId === 'string' && children.has(params.sessionId);
  if ((!PAGE_METHODS.has(method) && !targetCommand) || method.startsWith('Target.') && Object.hasOwn(params, 'targetId')) {
    throw new Error(`page protocol: ${method} is not available (this connection drives one tab)`);
  }
  if (method === 'Page.navigate' && (typeof params.url !== 'string' || !isSupportedBrowserNavigationUrl(params.url))) {
    throw new Error('page protocol: unsupported navigation URL');
  }
  if (method === 'Input.dispatchDragEvent' && [params.files, (params.data as { files?: unknown } | undefined)?.files].some(files => Array.isArray(files) && files.length > 0)) {
    throw new Error('page protocol: dragging local files is not available');
  }
}

function assertHistoryDestination(entries: Array<{ id: number; url: string }>, params: PageCommandParams): void {
  const entry = entries.find(value => value.id === params.entryId);
  if (!entry || !isSupportedBrowserNavigationUrl(entry.url)) throw new Error('page protocol: unsupported navigation history URL');
}

function dispatchPageCommand(
  debuggerApi: WebContents['debugger'],
  method: string,
  params: PageCommandParams,
  sessionId: string | undefined,
  options: PageProtocolOptions,
): Promise<unknown> {
  // Filter BEFORE native dispatch, including recursively attached OOPIF sessions.
  // Dropping worker events afterwards would leave an actual debugger on the worker.
  const nativeParams = method === 'Target.setAutoAttach' ? {
    autoAttach: params.autoAttach, flatten: true,
    waitForDebuggerOnStart: params.waitForDebuggerOnStart === true,
    filter: [{ type: 'iframe', exclude: false }, { exclude: true }],
  } : params;
  return method === 'Page.captureScreenshot' && !sessionId && options.capture
    ? options.capture(params)
    : debuggerApi.sendCommand(method, nativeParams, sessionId);
}

type PageCommandContext = {
  options: PageProtocolOptions;
  debuggerApi: WebContents['debugger'];
  children: ChildPageSessions;
  ready: Promise<void>;
  assertLive: () => void;
  ensureAttached: () => Promise<void>;
  bounded: BoundPageOperation;
};

async function sendPageCommand(
  { options, debuggerApi, children, ready, assertLive, ensureAttached, bounded }: PageCommandContext,
  method: string,
  params: PageCommandParams = {},
  sessionId?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  assertLive();
  assertPageSession(children, sessionId);
  assertPageCommand(method, params, children);
  if (method === 'DOM.setFileInputFiles' && Array.isArray(params.files)) {
    for (const file of params.files) {
      if (typeof file !== 'string' || !isAbsolute(file)) throw new Error('page protocol: invalid upload path');
      await requireAgentFileTreeAccess(file, { followLinks: true });
    }
  }
  await bounded(ready, signal);
  assertLive();
  signal?.throwIfAborted();
  assertPageSession(children, sessionId);
  await bounded(ensureAttached(), signal);
  assertLive();
  signal?.throwIfAborted();
  if (method === 'Page.navigateToHistoryEntry') {
    const history = await bounded(debuggerApi.sendCommand('Page.getNavigationHistory', {}, sessionId), signal) as {
      entries: Array<{ id: number; url: string }>;
    };
    assertHistoryDestination(history.entries, params);
    assertLive();
    signal?.throwIfAborted();
    assertPageSession(children, sessionId);
  }
  const native = dispatchPageCommand(debuggerApi, method, params, sessionId, options);
  options.sent?.(method, params, sessionId, native, signal);
  return bounded(native, signal);
}

async function maintainPageProtocol(
  protocol: PageProtocol,
  method: string,
  params: Record<string, unknown> = {},
  sessionId?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!pageProtocolMaintenance(method, params)) throw new Error('This command is not connection maintenance');
  if (method === 'Page.createIsolatedWorld') {
    const result = await protocol.send('Page.getFrameTree', {}, sessionId, signal) as { frameTree?: unknown };
    if (!pageTreeHasFrame(result?.frameTree, params.frameId)) throw new Error('Unknown frame in this page connection');
  }
  return protocol.send(method, params, sessionId, signal);
}

/**
 * Raw page protocol for App control. The host selects the contents before calling this function;
 * there is no contents-id lookup, target enumeration, Playwright adapter or browser tool here.
 * Closing/cancelling a lease releases its debugger, never the person's page or site login.
 */
export function createPageProtocol(contents: WebContents, options: PageProtocolOptions = {}): PageProtocol {
  if (contents.isDestroyed()) throw new Error('the browser tab was closed');
  const debuggerApi = contents.debugger;
  const lifetime = new AbortController();
  const messages = new Set<PageEvent>();
  const closures = new Set<(reason: string) => void>();
  const children: ChildPageSessions = new Map();
  let attached = false;
  let closed: string | undefined;
  let attaching: Promise<void> | undefined;
  const navigation = pageNavigationAccess(contents, reason => close(reason));

  const assertLive = () => {
    if (closed || contents.isDestroyed()) throw new Error(closed ?? 'the browser tab was closed');
    if (contents.isDestroyed()) throw new Error('the browser tab was closed');
    options.signal?.throwIfAborted();
    navigation.assertCurrent();
  };
  const bounded: BoundPageOperation = (operation, signal) => boundPageOperation(lifetime.signal, operation, signal);
  const ready = options.ready ?? Promise.resolve();
  void ready.catch(() => {});

  function ensureAttached(): Promise<void> {
    attaching ??= bounded(ready).then(() =>
      attachPageDebugger(debuggerApi, navigation, lifetime.signal, assertLive, (value) => { attached = value; }),
    );
    return attaching;
  }

  function onMessage(_event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) {
    publishPageMessage(method, params, sessionId, !closed && attached, children, messages, assertLive, close);
  }
  const onDetach = (_event: unknown, reason: string) => close(`debugger detached: ${reason}`);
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
    detachPageDebugger(contents, debuggerApi, attached);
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

  const commandContext: PageCommandContext = { options, debuggerApi, children, ready, assertLive, ensureAttached, bounded };
  const protocol: PageProtocol = {
    get attached() { return attached; },
    maintain: (method, params, sessionId, signal) => maintainPageProtocol(protocol, method, params, sessionId, signal),
    send: (method, params, sessionId, signal) => sendPageCommand(commandContext, method, params, sessionId, signal),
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
