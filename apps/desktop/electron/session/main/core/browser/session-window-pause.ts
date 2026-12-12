/**
 * Chrome creates the window of a `window.open` before Gugu can say whether the page may have it, and starts loading the address
 * at once: a window Gugu then closes has already asked the site for its page, which spends a one-time link. So the windows
 * pages open are caught while they are being created: Chrome is told to hold a new page until the debugger lets it start
 * (`Target.setAutoAttach` with `waitForDebuggerOnStart`), and nothing is requested while it is held.
 *
 * That is a browser-wide switch, so it is as narrow as it can be made: only page targets are attached (service workers, shared
 * workers and cross-process iframes never are), and a page that no tab of Gugu's opened a window for (Gugu's own tabs, a page
 * nobody listens to) is let go the moment it is held, with no judgment. A window held for a tab gets Gugu's decision, and
 * an unattended window is closed at the decision deadline, not allowed to load without a Gugu host.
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
  windowGone?(popup: string, targetGone: boolean): void;
  windowCreated?(): void;
  windowAddressChanged?(popup: string, url: string): void;
}

/** How long a held window waits for Gugu's decision before it must be closed. */
export const WINDOW_DECISION_MS = 2_000;

/** The target or session is already gone: not worth a log line, the window closed itself. */
const DEADLINE = new Error('Browser window decision did not settle within two seconds');

export type WindowClaim = 'kept' | 'gone' | 'timed-out';
type Hold = { session: string; timer?: ReturnType<typeof setTimeout>; deadline: number; done: AbortController; decided: boolean; owner?: WindowOwner };
const CLOSED = /^(No target with given id found|Target closed)\.?$/i;
const isTargetClosed = (error: unknown) => error instanceof Error && CLOSED.test(error.message);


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
    this.enabling ??= this.enable();
    const enabling = this.enabling;
    return enabling.catch(error => {
      if (this.enabling === enabling) this.enabling = undefined;
      // Keep all live owners registered; another owner may recover this connection.
      // Page destruction, not a transient enable failure, removes an owner.
      throw error;
    });
  }

  private async enable(): Promise<void> {
    await this.connection.send('Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'page', exclude: false }, { exclude: true }],
    });
  }

  unregister(owner: WindowOwner): void {
    if (this.owners.get(owner.targetId) === owner) this.owners.delete(owner.targetId);
  }

  takeLoginPopup(popup: string): boolean { return this.loginPopups.delete(popup); }

  /** Claim the live target, not merely a previously sent command. */
  async keep(popup: string, login: boolean): Promise<WindowClaim> {
    const hold = this.holds.get(popup);
    if (!hold || hold.decided) return 'gone';
    hold.decided = true;
    try {
      await this.resume(hold.session, hold.done.signal);
      if (this.holds.get(popup) !== hold) return 'gone';
    } catch (error) {
      if (this.holds.get(popup) !== hold) return 'gone';
      if (isTargetClosed(error)) { this.release(popup); return 'gone'; }
      await this.recoverClose(popup, hold);
      if (error === DEADLINE) return 'timed-out';
      throw error;
    }
    if (login) this.loginPopups.add(popup);
    this.release(popup, false);
    return 'kept';
  }

  async close(popup: string): Promise<void> {
    const hold = this.holds.get(popup);
    if (!hold || hold.decided) return;
    hold.decided = true;
    try {
      await this.untilSettled(this.send('Target.closeTarget', { targetId: popup }, undefined, hold.done.signal), hold.done.signal);
      this.release(popup);
    } catch (error) {
      if (isTargetClosed(error)) { this.release(popup); return; }
      if (error === DEADLINE) { await this.recoverClose(popup, hold); return; }
      this.rememberCloseFailure(popup, hold, error);
      throw error;
    }
  }

  private async targetPresent(id: string, signal: AbortSignal): Promise<boolean> {
    try { await this.boundedTargetCommand('Target.getTargetInfo', id, signal); return true; }
    catch (error) { if (isTargetClosed(error)) return false; throw error; }
  }

  private boundedTargetCommand(method: string, id: string, signal: AbortSignal): Promise<unknown> {
    return this.untilSettled(this.send(method, { targetId: id }, undefined, signal), signal);
  }

  private async recoverClose(id: string, hold: Hold): Promise<void> {
    if (this.holds.get(id) !== hold) return;
    const cleanup = new AbortController();
    const timer = setTimeout(() => cleanup.abort(DEADLINE), 750);
    timer.unref?.();
    try {
      if (await this.targetPresent(id, cleanup.signal)) {
        try { await this.boundedTargetCommand('Target.closeTarget', id, cleanup.signal); }
        catch (error) { if (!isTargetClosed(error)) throw error; }
        if (await this.targetPresent(id, cleanup.signal)) throw new Error('Denied browser window is still present after retry');
      }
      this.release(id);
    } catch (error) {
      if (!this.holds.has(id)) return;
      this.rememberCloseFailure(id, hold, error);
      throw error;
    } finally { clearTimeout(timer); }
  }

  private rememberCloseFailure(id: string, hold: Hold, error: unknown): void {
    clearTimeout(hold.timer);
    this.log.warn('Could not confirm a denied browser window closed', { targetId: id, error: String(error) });
    // Keep this decided hold until Chrome reports destruction; never let it be claimed later.
  }

  private send(method: string, params: Record<string, unknown>, session: string | undefined, signal: AbortSignal): Promise<unknown> {
    return this.connection.send(method, params, session, { signal, timeoutMs: WINDOW_DECISION_MS, onTimeout: () => {} });
  }

  private untilSettled(command: Promise<unknown>, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const settle = () => (signal.reason === DEADLINE || signal.reason?.name === 'TimeoutError') ? reject(DEADLINE) : resolve(undefined);
      signal.addEventListener('abort', settle, { once: true });
      if (signal.aborted) settle();
      void command.then(resolve, reject).finally(() => signal.removeEventListener('abort', settle));
    });
  }

  /** Lets the claimed page start, then drops the session that held it. */
  private async resume(session: string, signal = AbortSignal.timeout(WINDOW_DECISION_MS)): Promise<void> {
    await this.untilSettled(this.send('Runtime.runIfWaitingForDebugger', {}, session, signal), signal);
    if (!signal.aborted) await this.untilSettled(this.send('Target.detachFromTarget', { sessionId: session }, undefined, signal), signal);
  }

  private release(id: string, targetGone = true, reason?: Error): void {
    if (targetGone) this.loginPopups.delete(id);
    const hold = this.holds.get(id);
    if (hold) {
      clearTimeout(hold.timer);
      this.holds.delete(id);
      hold.done.abort(reason);
    }
    if (hold || targetGone) {
      for (const owner of this.owners.values()) owner.windowGone?.(id, targetGone);
    }
  }

  private hold(id: string, session: string, owner?: WindowOwner): void {
    this.holds.set(id, { session, owner, deadline: Date.now() + WINDOW_DECISION_MS, done: new AbortController(), decided: false });
    this.limit(id, WINDOW_DECISION_MS);
  }

  limit(id: string, remaining: number): void {
    const hold = this.holds.get(id);
    if (!hold || hold.decided) return;
    clearTimeout(hold.timer);
    const now = Date.now();
    hold.deadline = Math.min(hold.deadline, now + remaining);
    hold.timer = setTimeout(() => this.expire(id, hold), Math.max(0, hold.deadline - now));
    hold.timer.unref?.();
  }

  private expire(id: string, hold: Hold): void {
    hold.done.abort(DEADLINE);
    if (hold.decided) {
      this.log.warn('A browser window command reached its deadline', { targetId: id });
      return;
    }
    hold.decided = true;
    this.log.warn('An unclaimed browser window reached its deadline and will be closed', { targetId: id });
    void this.recoverClose(id, hold).catch(error => this.report(error));
  }

  private recordCreation(params: CdpEvent['params']): void {
    const info = params?.targetInfo as { openerId?: string; type?: string } | undefined;
    if (info?.type === 'page' && info.openerId) this.owners.get(info.openerId)?.windowCreated?.();
  }

  private readonly onEvent = (message: CdpEvent) => {
    if (message.method === 'Target.targetCreated') { this.recordCreation(message.params); return; }
    if (message.method === 'Target.targetDestroyed' && typeof message.params?.targetId === 'string') {
      this.release(message.params.targetId);
      return;
    }
    if (message.method === 'Target.targetInfoChanged') {
      const info = message.params?.targetInfo as { targetId?: string; url?: string } | undefined;
      if (info?.targetId && info.url) this.holds.get(info.targetId)?.owner?.windowAddressChanged?.(info.targetId, info.url);
      return;
    }
    if (message.method !== 'Target.attachedToTarget' || message.sessionId !== undefined || !message.params?.waitingForDebugger) return;
    const info = message.params.targetInfo as { targetId?: string; type?: string; openerId?: string; url?: string; canAccessOpener?: boolean } | undefined;
    const session = message.params.sessionId;
    if (typeof session !== 'string') return;
    const owner = info?.type === 'page' && typeof info.openerId === 'string' ? this.owners.get(info.openerId) : undefined;
    if (!info?.targetId || !info.openerId) { void this.resume(session).catch(error => this.report(error)); return; }
    const id = info.targetId;
    if (this.holds.has(id)) return;
    this.hold(id, session, owner);
    if (!owner) {
      void this.close(id).catch(error => this.report(error));
      return;
    }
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
