import { windowPauser, type PauserConnection, type WindowPauser } from './session-window-pause';

type OpenRequest = { url: string; features?: string[] };
type PausedWindow = { id: string; url: string; opener: boolean };
type WindowOpen = OpenRequest & { popup: string; opener: boolean };
const MATCH_WINDOW_MS = 1_000;

/** The opener's Page.windowOpen has features but no ID; its paused target has an ID but no features. */
export class PageWindows {
  private readonly requests = new Map<OpenRequest, ReturnType<typeof setTimeout>>();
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
    const timer = setTimeout(() => this.requests.delete(request), MATCH_WINDOW_MS);
    timer.unref?.();
    this.requests.set(request, timer);
    this.match();
  }

  windowPaused(id: string, _session: string, details: Omit<PausedWindow, 'id'>): void {
    this.paused.set(id, { id, ...details });
    this.match();
  }

  windowGone(id: string): void { this.paused.delete(id); }

  private match(): void {
    for (const window of this.paused.values()) {
      const pending = [...this.requests.keys()];
      const request = pending.find(request => window.url === request.url) ??
        (window.url === 'about:blank' ? pending[0] : undefined);
      if (!request) continue;
      clearTimeout(this.requests.get(request));
      this.requests.delete(request);
      this.paused.delete(window.id);
      this.announce({ ...request, popup: window.id, opener: window.opener });
    }
  }

  async keep(id: string, login: boolean): Promise<void> { await this.pauser?.keep(id, login); }

  async close(id: string): Promise<void> { await this.pauser?.close(id); }

  dispose(): void {
    this.pauser?.unregister(this);
    for (const timer of this.requests.values()) clearTimeout(timer);
    this.requests.clear();
    this.paused.clear();
  }
}
