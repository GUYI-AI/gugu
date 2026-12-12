import { windowPauser, WINDOW_DECISION_MS, type PauserConnection, type WindowPauser, type WindowClaim } from './session-window-pause';

type OpenRequest = { url: string; features?: string[] };
type PausedWindow = { id: string; url: string; opener: boolean; deadline: number };
type WindowOpen = OpenRequest & { popup: string; opener: boolean };
type PendingOpen = { timer: ReturnType<typeof setTimeout>; deadline: number };

/** The opener's Page.windowOpen has features but no ID; its paused target has an ID but no features. */
export class PageWindows {
  private readonly requests = new Map<OpenRequest, PendingOpen>();
  private readonly paused = new Map<string, PausedWindow>();
  private pauser?: WindowPauser;

  constructor(private readonly connection: PauserConnection, readonly targetId: string,
    private readonly announce: (event: WindowOpen) => void, private readonly report: (error: unknown) => void) {}

  enable(): Promise<void> {
    this.pauser ??= windowPauser(this.connection, { warn: (message, fields) => this.report({ message, ...fields }) });
    return this.pauser.register(this);
  }

  request(request: OpenRequest): void {
    if (!this.pauser) return;
    const deadline = Date.now() + WINDOW_DECISION_MS;
    const timer = setTimeout(() => this.requests.delete(request), WINDOW_DECISION_MS);
    timer.unref?.();
    this.requests.set(request, { timer, deadline });
    this.match();
  }

  windowPaused(id: string, _session: string, details: Pick<PausedWindow, 'url' | 'opener'>): void {
    this.paused.set(id, { id, ...details, deadline: Date.now() + WINDOW_DECISION_MS });
    this.match();
  }

  windowGone(id: string): void { this.paused.delete(id); }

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
    this.announce({ ...request, popup: window.id, opener: window.opener });
  }

  private match(): void {
    const now = Date.now();
    const windows = [...this.paused.values()].filter(window => window.deadline > now);
    const requests = [...this.requests.keys()].filter(request => this.requests.get(request)!.deadline > now);

    // Page.windowOpen has no target ID. Consume only unique address evidence before
    // considering a single blank target. Identical addresses with different dispositions are not distinguishable.
    for (const window of windows) {
      if (window.url === 'about:blank') continue;
      if (windows.filter(candidate => candidate.url === window.url).length !== 1) continue;
      const matches = requests.filter(request => request.url === window.url);
      if (matches.length === 1) this.claim(window, matches[0]!);
    }

    const remaining = requests.filter(request => this.requests.has(request));
    const unresolved = windows.filter(window => this.paused.has(window.id));
    if (remaining.length === 1 && unresolved.length === 1 && unresolved[0]!.url === 'about:blank') {
      this.claim(unresolved[0]!, remaining[0]!);
      return;
    }

    // For an ambiguous cohort, expire its targets no later than its oldest request.
    // A request disappearing cannot then turn an originally ambiguous target into a unique one.
    if (remaining.length > 1) this.limitUnresolved(unresolved, remaining);
  }

  private limitUnresolved(windows: PausedWindow[], requests: OpenRequest[]): void {
    const deadline = Math.min(...requests.map(request => this.requests.get(request)!.deadline));
    for (const window of windows) {
      window.deadline = Math.min(window.deadline, deadline);
      this.pauser?.limit(window.id, window.deadline - Date.now());
    }
  }

  keep(id: string, login: boolean): Promise<WindowClaim> { return this.pauser?.keep(id, login) ?? Promise.resolve('gone'); }

  async close(id: string): Promise<void> { await this.pauser?.close(id); }

  dispose(): void {
    this.pauser?.unregister(this);
    for (const { timer } of this.requests.values()) clearTimeout(timer);
    this.requests.clear();
    this.paused.clear();
  }
}
