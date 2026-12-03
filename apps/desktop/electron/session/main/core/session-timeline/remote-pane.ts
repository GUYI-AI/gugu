/**
 * #6264 Route tabs to the desktops watching this session. Queue supported tabs when nobody
 * can answer; external pages must reach a live viewer. The bounded queue lives in memory.
 * Older viewers advertise which panes they support (see pane-contract.ts).
 */
import { randomUUID } from 'node:crypto';
import type {
  SessionPaneTabsResult,
  SessionpagePaneFailure,
  SessionpagePaneIntent,
  SessionpagePaneOpenEvent,
  SessionpagePaneOpenRequest,
  SessionpagePaneTarget,
} from '@gugu/session-core/session-record/contract';

export const PANE_ACK_TIMEOUT_MS = 10_000;
export const MAX_QUEUED_PER_SESSION = 10;
export const MAX_QUEUED_SESSIONS = 100;
export const QUEUED_TTL_MS = 24 * 60 * 60_000;

export type RemotePaneErrorCode = 'no_browser' | 'viewer_outdated' | 'open_failed' | 'viewer_timeout' | 'no_viewer';

export class RemotePaneError extends Error {
  constructor(readonly code: RemotePaneErrorCode) {
    super(describeRemotePaneFailure(code));
    this.name = 'RemotePaneError';
  }
}

/** agent 读的那一句:发生了什么 + 接下来怎么做。英文(咕咕交给 agent 的文字一律英文,见 behavior gugu-plugin)。 */
export function describeRemotePaneFailure(code: RemotePaneErrorCode): string {
  switch (code) {
    case 'no_browser':
      return 'cannot open a page here: this session runs on a machine connected through a remote tunnel, and its workspace has no browser tab (only machines added over remote SSH have one). Put the URL in your reply instead, or save the page as a file in the working directory and open it with path.';
    case 'viewer_outdated':
      return 'cannot open this page here: the Gugu app showing this session is too old to render pages from this machine. Open the file with path instead (it shows in the file tab), or tell the person the path in your reply.';
    case 'open_failed':
      return 'the Gugu window showing this session could not open it. Tell the person the path or URL in your reply.';
    case 'viewer_timeout':
      return 'the Gugu window showing this session did not confirm within 10s, so the tab may not have opened. Tell the person the path or URL in your reply.';
    case 'no_viewer':
      return 'no Gugu window is showing this session right now, so the page could not be opened on the person\'s computer. Tell the person the URL.';
  }
}

/** 没人看着、已攒下时,工具结果里给 agent 的那一句(tab 本身就是信号,与本机同一条纪律:❌ 叫它再发消息催人)。 */
export const REMOTE_PANE_QUEUED_NOTE =
  'No one has this session open in Gugu right now. The tab will open in this session\'s workspace the next time someone opens the session.';

/**
 * #6264 桌面还挂着订阅、却 10 秒没回话(合盖睡着 / 被杀而没来得及退订,订阅要 90 秒 + 清扫才拆):
 * 与「没人看着」同一个处理 —— 攒着,那台桌面醒来(下一次保活)或下一台打开会话时补开。❌ 报超时让 tab 永远不出现。
 */
export const REMOTE_PANE_UNCONFIRMED_NOTE =
  'The Gugu window showing this session did not answer in time (it may be asleep). The tab will open in this session\'s workspace as soon as that window is back, or the next time someone opens the session.';

export function remotePaneQueuedNote(outcome: { queued: true; unconfirmed?: true }): string {
  return outcome.unconfirmed ? REMOTE_PANE_UNCONFIRMED_NOTE : REMOTE_PANE_QUEUED_NOTE;
}

/** 咕咕 server 上的文件格只读会话工作目录里的东西(远端工作区的边界,见 remote-workspace.ts)。 */
export function describeOutsideWorkspace(root: string): string {
  return `cannot open this file here: on a Gugu server the workspace pane only shows files inside this session's working directory (${root}). Copy the file into it and open that copy, or send it with message_send (file_path).`;
}

/**
 * `file:` 网页在桌面的浏览器格里渲染:字节经会话工作区的读文件动词从这台机器取,所以只认**会话工作目录里**的文件
 * (与文件格同一道边界)。目录外的、不是文件的,当场说清楚,❌ 推过去再开出一个打不开的页。
 */
export function describePageOutsideWorkspace(root: string): string {
  return `cannot open this page here: on a Gugu server the browser tab only renders files inside this session's working directory (${root}). Save the page there and open file://<that path>, or open it with path.`;
}

export const REMOTE_PANE_PAGE_NOT_FILE =
  'cannot open this page here: the file:// URL does not point to a file on this machine. Check the path, or open a file with path.';

/** 这一格是「这台机器上的网页」(`file:`)—— 只有渲染得了它的桌面开得了。 */
export function isRemotePageTarget(target: SessionpagePaneTarget): boolean {
  return target.kind === 'browser' && target.url.startsWith('file:');
}

/** #1607 An App's own tab for this task opens on the desktop showing it; a file of this machine handed to an App's tab does not yet. */
export const REMOTE_PANE_NO_APPS =
  'cannot open this file in an App tab here: this session runs on a Gugu server, and a file of this machine opens only in the file tab of the desktop showing it. Open it with path alone.';

export type RemotePaneOutcome = ({ opened: true } & SessionPaneTabsResult) | { queued: true; unconfirmed?: true };

type Viewer = {
  subscriptionId: string;
  sessionId: string;
  browser: boolean;
  /** 渲染得了这台机器上的 `file:` 网页(老桌面不带 = 不能)。 */
  pages: boolean;
  /** 接得住「在人那一侧打开网页」(`external`,见 remote-open-external.ts;老桌面不带 = 不能)。 */
  external: boolean;
  tabs: boolean;
  /** Opens App tabs a program here asks for (older desktops do not). */
  apps: boolean;
  /** 最后一次订上 / 保活的时刻:列 / 关页签只问最近还活着的那一台。 */
  seenAt: number;
  publish: (event: SessionpagePaneOpenEvent) => void;
};

/** 这台桌面开不开得了这一格。 */
function canOpen(viewer: Pick<Viewer, 'browser' | 'pages' | 'external' | 'tabs' | 'apps'>, target: SessionpagePaneTarget): boolean {
  if (target.kind === 'app-tab') return viewer.apps;
  if (target.kind === 'tabs' || target.kind === 'close-tab') return viewer.tabs;
  if (target.kind === 'external') return viewer.external;
  if (target.kind !== 'browser') return true;
  return viewer.browser && (!isRemotePageTarget(target) || viewer.pages);
}

/** `left` 只在内部用:推给的桌面在回话前全走了(关掉会话 / 被清扫),与「没人看着」同一个处理。 */
type Settled = ({ ok: true } & SessionPaneTabsResult) | { ok: false; code: RemotePaneErrorCode | 'left'; error?: string };

type Waiter = {
  outstanding: Set<string>;
  failures: SessionpagePaneFailure[];
  settle: (outcome: Settled) => void;
};

type Queued = { request: SessionpagePaneOpenRequest; at: number };

export type RemotePaneRouteOptions = {
  ackTimeoutMs?: number;
  now?: () => number;
  newId?: () => string;
  log?: (message: string, fields: Record<string, unknown>) => void;
};

export type RemotePaneRoute = ReturnType<typeof createRemotePaneRoute>;

function sameTarget(a: SessionpagePaneTarget, b: SessionpagePaneTarget): boolean {
  if (a.kind === 'file' && b.kind === 'file') return a.path === b.path;
  if (a.kind === 'browser' && b.kind === 'browser') return a.url === b.url;
  if (a.kind === 'app-tab' && b.kind === 'app-tab') return a.tabKind === b.tabKind;
  return false;
}

type PaneLog = NonNullable<RemotePaneRouteOptions['log']>;

function createPendingPaneRequests(now: () => number) {
  /** 会话 → 没人看着时攒下的请求(Map 的插入序 = 最早攒的会话在前,超额时先丢它)。 */
  const queued = new Map<string, Queued[]>();
  const enqueue = (request: SessionpagePaneOpenRequest) => {
    const list = (queued.get(request.sessionId) ?? []).filter((entry) => !sameTarget(entry.request.target, request.target));
    list.push({ request, at: now() });
    queued.delete(request.sessionId);
    queued.set(request.sessionId, list.slice(-MAX_QUEUED_PER_SESSION));
    if (queued.size > MAX_QUEUED_SESSIONS) {
      const oldest = queued.keys().next().value as string;
      queued.delete(oldest);
    }
  };

  const dropQueued = (requestId: string): boolean => {
    for (const [sessionId, list] of queued) {
      const rest = list.filter((entry) => entry.request.requestId !== requestId);
      if (rest.length === list.length) continue;
      if (rest.length > 0) queued.set(sessionId, rest);
      else queued.delete(sessionId);
      return true;
    }
    return false;
  };

  function prune(sessionId: string): Queued[] {
    const fresh = (queued.get(sessionId) ?? []).filter((entry) => now() - entry.at <= QUEUED_TTL_MS);
    if (fresh.length > 0) queued.set(sessionId, fresh);
    else queued.delete(sessionId);
    return fresh;
  }

  return { enqueue, drop: dropQueued, prune, list: (sessionId: string) => queued.get(sessionId) ?? [] };
}

type PendingPaneRequests = ReturnType<typeof createPendingPaneRequests>;

function paneFailureCode(failures: SessionpagePaneFailure[]): 'no_browser' | 'open_failed' {
  return failures.includes('no_browser') ? 'no_browser' : 'open_failed';
}

function publishPaneRequest(viewer: Viewer, request: SessionpagePaneOpenRequest, log: PaneLog, onError: string): void {
  const { subscriptionId } = viewer;
  try {
    viewer.publish({ type: 'taskpage.pane.open', subscriptionId, request });
  } catch (error) {
    log(onError, { subscriptionId, error: String(error) });
  }
}

function dropPaneViewerFromWaiters(waiters: Map<string, Waiter>, subscriptionId: string): void {
  for (const waiter of waiters.values()) {
    if (!waiter.outstanding.delete(subscriptionId)) continue;
    // A departing last viewer leaves the request queued unless another viewer reported failure.
    if (waiter.outstanding.size === 0) {
      waiter.settle({ ok: false, code: waiter.failures.length ? paneFailureCode(waiter.failures) : 'left' });
    }
  }
}

function selectPaneViewers(watching: Viewer[], target: SessionpagePaneTarget) {
  let capable = watching.filter((viewer) => canOpen(viewer, target));
  const managing = target.kind === 'tabs' || target.kind === 'close-tab';
  if (managing) {
    if (watching.length === 0) throw new Error('No Gugu window is showing this task; open it before listing or closing tabs.');
    if (capable.length === 0) throw new Error('The Gugu window showing this task is too old to list or close tabs. Update Gugu.');
    // One task may be shown on several desktops. Inspect/close on exactly one, never broadcast a close.
    capable = [capable.sort((a, b) => b.seenAt - a.seenAt)[0]!];
  }

  if (watching.length > 0 && capable.length === 0) {
    // 有浏览器格、只是太旧渲染不了这台机器上的网页 ⇒ 说「旧」,❌ 说「没有浏览器」让 agent 以为这台机器连不了网页。
    const outdated =
      target.kind === 'external' || target.kind === 'app-tab' || (isRemotePageTarget(target) && watching.some((viewer) => viewer.browser));
    throw new RemotePaneError(outdated ? 'viewer_outdated' : 'no_browser');
  }
  return { capable, managing };
}

function waitForPaneAcknowledgement(waiters: Map<string, Waiter>, request: SessionpagePaneOpenRequest, capable: Viewer[],
  ackTimeoutMs: number, signal: AbortSignal | undefined, log: PaneLog): Promise<Settled> {
  return new Promise<Settled>((resolve, reject) => {
    const timer = request.target.kind === 'close-tab' ? null : setTimeout(() => settle({ ok: false, code: 'viewer_timeout' }), ackTimeoutMs);
    timer?.unref();
    const abort = () => {
      cleanup();
      reject(signal?.reason);
    };
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      waiters.delete(request.requestId);
      signal?.removeEventListener('abort', abort);
    };
    const settle = (result: Settled) => {
      cleanup();
      resolve(result);
    };
    waiters.set(request.requestId, {
      outstanding: new Set(capable.map((viewer) => viewer.subscriptionId)),
      failures: [],
      settle,
    });
    signal?.addEventListener('abort', abort, { once: true });
    for (const viewer of capable) publishPaneRequest(viewer, request, log, 'pane open publish failed');
  });
}

function settlePaneOpen(outcome: Settled, managing: boolean, target: SessionpagePaneTarget, request: SessionpagePaneOpenRequest,
  pending: PendingPaneRequests, log: PaneLog): RemotePaneOutcome {
  if (outcome.ok) return { opened: true, ...(outcome.tabs ? { tabs: outcome.tabs } : {}), ...(outcome.closed === undefined ? {} : { closed: outcome.closed }) };
  if (managing) throw new Error(outcome.error ?? (outcome.code === 'left' ? 'The Gugu window showing this task disconnected.' : describeRemotePaneFailure(outcome.code)));
  if (outcome.code === 'left') {
    if (target.kind === 'external') throw new RemotePaneError('no_viewer');
    pending.enqueue(request);
    return { queued: true };
  }
  if (outcome.code === 'viewer_timeout' && target.kind !== 'external') {
    // An unanswered tab is retried on keepalive or a new subscription; a late ack removes it.
    log('pane open unconfirmed, queued', { requestId: request.requestId, sessionId: request.sessionId });
    pending.enqueue(request);
    return { queued: true, unconfirmed: true };
  }
  throw new RemotePaneError(outcome.code);
}

export function createRemotePaneRoute(options: RemotePaneRouteOptions = {}) {
  const ackTimeoutMs = options.ackTimeoutMs ?? PANE_ACK_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? (() => randomUUID());
  const log = options.log ?? (() => undefined);
  const waiters = new Map<string, Waiter>();
  const pending = createPendingPaneRequests(now);
  const viewers = new Map<string, Viewer>();
  // If only non-browser viewers have ever connected, browser requests cannot be queued.
  let browserSeen: 'unknown' | 'some' | 'none' = 'unknown';
  const viewersOf = (sessionId: string) => [...viewers.values()].filter(viewer => viewer.sessionId === sessionId);

  return {
    subscribe(
      input: { subscriptionId: string; sessionId: string; browser: boolean; pages?: boolean; external?: boolean; tabs?: boolean; apps?: boolean },
      publish: (event: SessionpagePaneOpenEvent) => void
    ): { pending: SessionpagePaneOpenRequest[] } {
      const viewer: Viewer = { ...input, pages: input.pages === true, external: input.external === true, tabs: input.tabs === true, apps: input.apps === true, seenAt: now(), publish };
      viewers.set(input.subscriptionId, viewer);
      if (input.browser) browserSeen = 'some';
      else if (browserSeen === 'unknown') browserSeen = 'none';
      const fresh = pending.prune(input.sessionId);
      // Only send supported tabs. They remain queued until the viewer acknowledges them.
      return { pending: fresh.filter((entry) => canOpen(viewer, entry.request.target)).map((entry) => entry.request) };
    },

    unsubscribe(subscriptionId: string): boolean {
      const had = viewers.delete(subscriptionId);
      if (had) dropPaneViewerFromWaiters(waiters, subscriptionId);
      return had;
    },

    has(subscriptionId: string): boolean {
      return viewers.has(subscriptionId);
    },

    watching(sessionId: string): boolean {
      return viewersOf(sessionId).length > 0;
    },

    // #6264 A desktop waking from sleep retries supported tabs on its keepalive. The viewer deduplicates
    // by request ID, and the route keeps the request pending until an ack.
    touch(subscriptionId: string): number {
      const viewer = viewers.get(subscriptionId);
      if (!viewer) return 0;
      viewer.seenAt = now();
      const list = pending.list(viewer.sessionId);
      const deliver = list.filter((entry) => now() - entry.at <= QUEUED_TTL_MS && canOpen(viewer, entry.request.target));
      for (const { request } of deliver) publishPaneRequest(viewer, request, log, 'pane redeliver publish failed');
      return deliver.length;
    },

    ack(input: { requestId: string; subscriptionId: string; ok: boolean; failure?: SessionpagePaneFailure; error?: string } & SessionPaneTabsResult): boolean {
      const waiter = waiters.get(input.requestId);
      if (!waiter || !waiter.outstanding.has(input.subscriptionId)) {
        // An ack after queuing still settles that delivery, including a reported failure.
        const dropped = pending.drop(input.requestId);
        if (!dropped) log('pane ack without a waiting request', { ...input });
        return false;
      }
      if (input.ok) {
        waiter.settle({ ok: true, ...(input.tabs ? { tabs: input.tabs } : {}), ...(input.closed === undefined ? {} : { closed: input.closed }) });
        return true;
      }
      waiter.outstanding.delete(input.subscriptionId);
      waiter.failures.push(input.failure ?? 'open_failed');
      if (waiter.outstanding.size === 0) {
        waiter.settle({ ok: false, code: paneFailureCode(waiter.failures), ...(input.error ? { error: input.error } : {}) });
      }
      return true;
    },

    async open(
      sessionId: string,
      target: SessionpagePaneTarget,
      intent: SessionpagePaneIntent,
      signal?: AbortSignal
    ): Promise<RemotePaneOutcome> {
      signal?.throwIfAborted();
      const request: SessionpagePaneOpenRequest = { requestId: newId(), sessionId, target, intent };
      const watching = viewersOf(sessionId);
      const { capable, managing } = selectPaneViewers(watching, target);

      if (watching.length === 0) {
        if (target.kind === 'browser' && browserSeen === 'none') throw new RemotePaneError('no_browser');
        // The initiating program may be waiting for a browser callback, so external pages cannot queue.
        if (!sessionId || target.kind === 'external') throw new RemotePaneError('no_viewer');
        pending.enqueue(request);
        return { queued: true };
      }
      const outcome = await waitForPaneAcknowledgement(waiters, request, capable, ackTimeoutMs, signal, log);
      return settlePaneOpen(outcome, managing, target, request, pending, log);
    },
  };
}

let shared: RemotePaneRoute | null = null;

/** 这台机器上一份:工具那头(session-orchestration)与设备 RPC 那头(device-rpc)共用。 */
export function sharedRemotePaneRoute(): RemotePaneRoute {
  return (shared ??= createRemotePaneRoute());
}
