import { decideWindowOpen, windowOpenDisposition } from './browser-window-open';
import { windowPauser, WINDOW_DECISION_MS, type PauserConnection, type WindowPauser, type WindowClaim } from './session-window-pause';

type OpenRequest = { url: string; features?: string[]; userGesture?: boolean };
type PausedWindow = { id: string; url: string; opener: boolean; deadline: number };
type WindowOpen = OpenRequest & { popup: string; opener: boolean };
type PendingOpen = { timer: ReturnType<typeof setTimeout>; deadline: number };
type Conflict = { requests: Set<OpenRequest>; targets: Set<string>; destroyed: Set<string> };
type SnapshotTarget = { targetId?: string; openerId?: string };

/** Identical ordinary tabs do not require distinguishing which request owns which target. */
function interchangeableTabs(requests: OpenRequest[], windows: PausedWindow[]): boolean {
  const first = requests[0];
  if (!first || windows.length > requests.length) return false;
  const disposition = windowOpenDisposition(first.features);
  const features = [...first.features ?? []].sort().join('\0');
  return decideWindowOpen({ url: first.url, disposition }) === 'tab'
    && requests.every(request => [...request.features ?? []].sort().join('\0') === features)
    && windows.every(window => window.opener === windows[0]?.opener);
}

/** The opener's Page.windowOpen has features but no ID; its paused target has an ID but no features. */
export class PageWindows {
  private readonly requests = new Map<OpenRequest, PendingOpen>();
  private readonly paused = new Map<string, PausedWindow>();
  private pauser?: WindowPauser;
  // Expired requests can still produce Chrome targets. Keep their identity and
  // features until a uniquely attributable target is gone, not just its address seen.
  private readonly expired = new Set<OpenRequest>();
  private readonly expiredTargets = new Map<string, OpenRequest>();
  private readonly conflicts = new Map<string, Conflict>();
  private windowVersion = 0;
  private readonly offeredTargets = new Set<string>();
  private readonly hostedTargets = new Set<string>();

  constructor(private readonly connection: PauserConnection, readonly targetId: string,
    private readonly announce: (event: WindowOpen) => void, private readonly report: (error: unknown) => void) {}

  enable(): Promise<void> {
    this.pauser ??= windowPauser(this.connection, { warn: (message, fields) => this.report({ message, ...fields }) });
    return this.pauser.register(this);
  }

  request(request: OpenRequest, openerSession?: string): void {
    if (!this.pauser) return;
    this.windowVersion++;
    const hostedBeforeRequest = request.userGesture === false ? new Set(this.hostedTargets) : undefined;
    const deadline = Date.now() + WINDOW_DECISION_MS;
    const timer = setTimeout(() => this.expire(request), WINDOW_DECISION_MS);
    timer.unref?.();
    this.requests.set(request, { timer, deadline });
    this.match();
    if (hostedBeforeRequest && openerSession) {
      void this.verifyNoTarget(request, openerSession, this.windowVersion, hostedBeforeRequest).catch(() => {});
    }
  }

  windowCreated(): void { this.windowVersion++; }

  private forgetRequest(request: OpenRequest): void {
    clearTimeout(this.requests.get(request)?.timer);
    this.requests.delete(request);
    this.expired.delete(request);
  }

  private async verifyNoTarget(request: OpenRequest, openerSession: string, version: number,
    hostedBeforeRequest: ReadonlySet<string>): Promise<void> {
    const wait = { signal: AbortSignal.timeout(WINDOW_DECISION_MS), timeoutMs: WINDOW_DECISION_MS, onTimeout: () => {} };
    // The gesture bit only selects a possible blocked request to probe. The opener
    // must answer after window.open returns, then the browser must confirm no target.
    const opener = await this.connection.send('Runtime.evaluate', { expression: 'void 0', silent: true }, openerSession, wait) as
      { result?: { type?: string }; exceptionDetails?: unknown };
    if (opener?.exceptionDetails || opener?.result?.type !== 'undefined' || this.windowVersion !== version) return;
    const snapshot = await this.connection.send('Target.getTargets', {}, undefined, wait) as { targetInfos?: SnapshotTarget[] };
    if (this.windowVersion !== version || !this.snapshotHasNoPopup(snapshot?.targetInfos, hostedBeforeRequest)) return;
    this.forgetRequest(request);
    this.match();
  }

  private snapshotHasNoPopup(targets: SnapshotTarget[] | undefined, hostedBeforeRequest: ReadonlySet<string>): boolean {
    return Array.isArray(targets) && targets.some(target => target.targetId === this.targetId)
      && !targets.some(target => target.openerId === this.targetId && !hostedBeforeRequest.has(target.targetId ?? ''));
  }

  private expire(request: OpenRequest): void {
    clearTimeout(this.requests.get(request)?.timer);
    if (this.requests.delete(request)) this.expired.add(request);
  }

  windowPaused(id: string, _session: string, details: Pick<PausedWindow, 'url' | 'opener'>): void {
    this.windowCreated();
    this.paused.set(id, { id, ...details, deadline: Date.now() + WINDOW_DECISION_MS });
    this.match();
  }

  windowGone(id: string, targetGone: boolean): void {
    this.paused.delete(id);
    if (!targetGone) return;
    this.offeredTargets.delete(id);
    this.hostedTargets.delete(id);
    const expired = this.expiredTargets.get(id);
    if (expired) {
      this.expiredTargets.delete(id);
      this.expired.delete(expired);
    }
    if (this.resolveConflicts(id) || expired) this.match();
  }

  private resolveConflicts(id: string): boolean {
    let resolved = false;
    for (const [address, conflict] of this.conflicts) {
      if (!conflict.targets.has(id)) continue;
      conflict.destroyed.add(id);
      if (conflict.targets.size < conflict.requests.size || conflict.destroyed.size !== conflict.targets.size) continue;
      for (const request of conflict.requests) this.forgetRequest(request);
      this.conflicts.delete(address);
      resolved = true;
    }
    return resolved;
  }

  private recordConflict(address: string, candidates: PausedWindow[], requests: OpenRequest[]): void {
    const conflict = this.conflicts.get(address) ?? { requests: new Set<OpenRequest>(), targets: new Set<string>(), destroyed: new Set<string>() };
    for (const request of requests) conflict.requests.add(request);
    for (const window of candidates) conflict.targets.add(window.id);
    this.conflicts.set(address, conflict);
  }

  private quarantineExpired(candidates: PausedWindow[], expired: OpenRequest[]): void {
    if (candidates.length !== 1 || expired.length !== 1) return;
    const [window] = candidates;
    const [request] = expired;
    if ([...this.expiredTargets.values()].includes(request!)) return;
    this.paused.delete(window!.id);
    this.expiredTargets.set(window!.id, request!);
    // The pauser still owns the target and will close it at the existing deadline.
  }

  windowAddressChanged(id: string, url: string): void {
    const window = this.paused.get(id);
    if (!window || url === 'about:blank') return;
    window.url = url;
    this.match();
  }

  private claim(window: PausedWindow, request: OpenRequest): void {
    const pending = this.requests.get(request)!;
    clearTimeout(pending.timer);
    this.requests.delete(request);
    this.paused.delete(window.id);
    this.pauser?.limit(window.id, pending.deadline - Date.now());
    this.offeredTargets.add(window.id);
    this.announce({ ...request, popup: window.id, opener: window.opener });
  }

  private match(): void {
    const now = Date.now();
    const windows = [...this.paused.values()].filter(window => window.deadline > now);
    // Check wall time as well as the timer callback; protocol events can run first.
    for (const [request, pending] of this.requests) if (pending.deadline <= now) this.expire(request);
    const requests = [...this.requests.keys()];

    // An address is stronger than the order of events, but it isn't evidence
    // about window kind when both an old and a new request chose that address.
    const addresses = new Set(windows.map(window => window.url));
    addresses.delete('about:blank');
    for (const address of addresses) this.matchAddress(address, windows, requests);

    const remaining = requests.filter(request => this.requests.has(request));
    const unresolved = windows.filter(window => this.paused.has(window.id));
    if (!this.expired.size && remaining.length === 1 && unresolved.length === 1 && unresolved[0]!.url === 'about:blank') {
      this.claim(unresolved[0]!, remaining[0]!);
      return;
    }

    // For an ambiguous cohort, expire its targets no later than its oldest request.
    // A request disappearing cannot then turn an originally ambiguous target into a unique one.
    if (remaining.length > 1) this.limitUnresolved(unresolved, remaining);
  }

  private matchAddress(address: string, windows: PausedWindow[], requests: OpenRequest[]): void {
    const candidates = windows.filter(window => window.url === address);
    const matches = requests.filter(request => request.url === address);
    const expired = [...this.expired].filter(request => request.url === address);
    const all = [...expired, ...matches];
    if (this.conflicts.has(address) || (matches.length && expired.length && !interchangeableTabs(all, candidates))) {
      this.recordConflict(address, candidates, all);
      return;
    }
    if (!matches.length) { this.quarantineExpired(candidates, expired); return; }
    if (matches.length === 1 && candidates.length === 1) this.claim(candidates[0]!, matches[0]!);
    else if (interchangeableTabs(matches, candidates)) {
      candidates.forEach((window, index) => this.claim(window, matches[index]!));
    }
  }

  private limitUnresolved(windows: PausedWindow[], requests: OpenRequest[]): void {
    const deadline = Math.min(...requests.map(request => this.requests.get(request)!.deadline));
    for (const window of windows) {
      window.deadline = Math.min(window.deadline, deadline);
      this.pauser?.limit(window.id, window.deadline - Date.now());
    }
  }

  windowHandedOff(id: string): void {
    if (this.offeredTargets.delete(id)) this.hostedTargets.add(id);
  }

  keep(id: string, login: boolean): Promise<WindowClaim> { return this.pauser?.keep(id, login) ?? Promise.resolve('gone'); }

  async close(id: string): Promise<void> { await this.pauser?.close(id); }

  dispose(): void {
    this.pauser?.unregister(this);
    for (const { timer } of this.requests.values()) clearTimeout(timer);
    this.requests.clear();
    this.paused.clear();
    this.expired.clear();
    this.expiredTargets.clear();
    this.conflicts.clear();
    this.offeredTargets.clear();
    this.hostedTargets.clear();
    this.windowVersion++;
  }
}
