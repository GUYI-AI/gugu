/**
 * Chrome creates the window of a `window.open` before Gugu can say whether the page may have it, and starts loading the address
 * at once: a window Gugu then closes has already asked the site for its page, which spends a one-time link. So the windows
 * pages open are caught while they are being created: Chrome is told to hold a new page until the debugger lets it start
 * (`Target.setAutoAttach` with `waitForDebuggerOnStart`), and nothing is requested while it is held.
 *
 * That is a browser-wide switch, so it is as narrow as it can be made: only page targets are attached (service workers, shared
 * workers and cross-process iframes never are), and a page that no tab of Gugu's opened a window for (Gugu's own tabs, a page
 * nobody listens to) is let go the moment it is held, with no judgment. A window held for a tab gets Gugu's decision, and
 * whatever goes wrong, or when no decision comes in time, it is let go as Chrome made it and the reason is logged.
 */

type CdpEvent = { method?: string; params?: Record<string, unknown>; sessionId?: string };

export interface PauserConnection {
  send(method: string, params?: Record<string, unknown>, sessionId?: string,
    wait?: { signal: AbortSignal; timeoutMs: number; onTimeout(error: unknown): void }): Promise<unknown>;
  on(event: 'event', listener: (message: CdpEvent) => void): unknown;
  off(event: 'event', listener: (message: CdpEvent) => void): unknown;
}

export interface PauserLog {
  warn(message: string, fields?: object): void;
}

/** A page that hears about the windows it opens, and decides what becomes of each window Chrome holds. */
export interface WindowOwner {
  readonly targetId: string;
  /** Chrome holds `popup`, a window this page opened; `session` is the debugger session the hold belongs to. */
  windowPaused(popup: string, session: string, details: { url: string; opener: boolean }): void;
  windowGone?(popup: string): void;
}

/** How long a held window waits for Gugu's decision before it is let go as Chrome made it. */
export const WINDOW_DECISION_MS = 2_000;

/** The target or session is already gone: not worth a log line, the window closed itself. */
const GONE = /No target with given id|Session with given id not found|Target closed|Cannot find context|session closed/i;

const DEADLINE = new Error('Browser window decision did not settle within two seconds');

type Hold = { session: string; timer: ReturnType<typeof setTimeout>; done: AbortController; decided: boolean };

export class WindowPauser {
  private readonly owners = new Map<string, WindowOwner>();
  private readonly holds = new Map<string, Hold>();
  private readonly loginPopups = new Set<string>();
  private enabling?: Promise<void>;

  constructor(private readonly connection: PauserConnection, readonly log: PauserLog) {
    connection.on('event', this.onEvent);
  }

  /** From now on the windows this page opens are held for it. */
  register(owner: WindowOwner): Promise<void> {
    this.owners.set(owner.targetId, owner);
    return this.enabling ??= this.connection.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: 'page', exclude: false }, { exclude: true }],
    }).then(() => undefined);
  }

  unregister(owner: WindowOwner): void {
    if (this.owners.get(owner.targetId) === owner) this.owners.delete(owner.targetId);
  }

  takeLoginPopup(popup: string): boolean { return this.loginPopups.delete(popup); }

  /** Resolve once, whether the deciding consumer or Chrome reaches the target first. */
  async keep(popup: string, login: boolean): Promise<void> {
    const hold = this.holds.get(popup);
    if (!hold || hold.decided) return;
    hold.decided = true;
    if (login) this.loginPopups.add(popup);
    try { await this.resume(hold.session, hold.done.signal); }
    finally { this.release(popup, false); }
  }

  async close(popup: string): Promise<void> {
    const hold = this.holds.get(popup);
    if (!hold || hold.decided) return; // The target closed itself after it was handed out.
    hold.decided = true;
    try { await this.untilSettled(this.send('Target.closeTarget', { targetId: popup }, undefined, hold.done.signal), hold.done.signal); }
    catch (error) { if (!(error instanceof Error && /^No target with given id found\.?$|^Target closed\.?$/i.test(error.message))) throw error; }
    finally { this.release(popup); }
  }

  private send(method: string, params: Record<string, unknown>, session: string | undefined, signal: AbortSignal): Promise<unknown> {
    return this.connection.send(method, params, session, { signal, timeoutMs: WINDOW_DECISION_MS, onTimeout: () => {} });
  }

  private untilSettled(command: Promise<unknown>, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const settle = () => signal.reason === DEADLINE ? reject(DEADLINE) : resolve(undefined);
      signal.addEventListener('abort', settle, { once: true });
      if (signal.aborted) settle();
      void command.then(resolve, reject).finally(() => signal.removeEventListener('abort', settle));
    });
  }

  /** Lets a held page start, then drops the session that held it. */
  async resume(session: string, signal = AbortSignal.timeout(WINDOW_DECISION_MS)): Promise<void> {
    try {
      await this.untilSettled(this.send('Runtime.runIfWaitingForDebugger', {}, session, signal), signal);
    } catch (error) {
      if (error === DEADLINE || signal.reason === DEADLINE) {
        // Ask Chrome to drop the debugger hold even when it did not acknowledge the resume.
        void this.send('Target.detachFromTarget', { sessionId: session }, undefined, AbortSignal.timeout(250)).catch(() => {});
      }
      if (!(error instanceof Error && GONE.test(error.message))) throw error;
      return;
    }
    if (signal.aborted) return;
    await this.untilSettled(this.send('Target.detachFromTarget', { sessionId: session }, undefined, signal), signal);
  }

  private release(id: string, targetGone = true, reason?: Error): void {
    if (targetGone) this.loginPopups.delete(id);
    const hold = this.holds.get(id);
    if (!hold) return;
    clearTimeout(hold.timer);
    this.holds.delete(id);
    hold.done.abort(reason);
    for (const owner of this.owners.values()) owner.windowGone?.(id);
  }

  private hold(id: string, session: string): Hold {
    const done = new AbortController();
    const timer = setTimeout(() => {
      if (!hold.decided) void this.keep(id, false).catch(error => this.report(error));
      this.release(id, false, DEADLINE);
    }, WINDOW_DECISION_MS);
    timer.unref?.();
    const hold = { session, timer, done, decided: false };
    this.holds.set(id, hold);
    return hold;
  }

  private readonly onEvent = (message: CdpEvent) => {
    if (message.method === 'Target.targetDestroyed' && typeof message.params?.targetId === 'string') {
      this.release(message.params.targetId);
      return;
    }
    if (message.method !== 'Target.attachedToTarget' || message.sessionId !== undefined || !message.params?.waitingForDebugger) return;
    const info = message.params.targetInfo as { targetId?: string; type?: string; openerId?: string; url?: string; canAccessOpener?: boolean } | undefined;
    const session = message.params.sessionId;
    if (typeof session !== 'string') return;
    const owner = info?.type === 'page' && typeof info.openerId === 'string' ? this.owners.get(info.openerId) : undefined;
    if (!owner || !info?.targetId) { void this.resume(session).catch(error => this.report(error)); return; }
    const id = info.targetId;
    this.hold(id, session);
    owner.windowPaused(id, session, { url: info.url || 'about:blank', opener: info.canAccessOpener !== false });
  };

  private report(error: unknown): void {
    this.log.warn('Could not release a held browser window', { error: String(error) });
  }
}

const pausers = new WeakMap<object, WindowPauser>();

/** The one pauser of a browser connection. The first caller gives the log; a browser that logs makes it before any page asks. */
export function windowPauser(connection: PauserConnection, log: PauserLog): WindowPauser {
  let pauser = pausers.get(connection);
  if (!pauser) { pauser = new WindowPauser(connection, log); pausers.set(connection, pauser); }
  return pauser;
}


/** Pause picture delivery while the app covers the page, without replacing the page or its opener. */
export function sessionWindowVisibility(setPaused: (paused: boolean) => Promise<void>): (occluded: boolean) => Promise<void> {
  let current = false;
  let pending = Promise.resolve();
  return occluded => {
    pending = pending.catch(() => undefined).then(async () => {
      if (current === occluded) return;
      await setPaused(occluded);
      current = occluded;
    });
    return pending;
  };
}
