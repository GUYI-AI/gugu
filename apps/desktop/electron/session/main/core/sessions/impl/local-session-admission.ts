import { agentHookService } from '@main/core/agent-hooks/agent-hook-service';

/**
 * One spawn's native session acknowledgment, plus whether that spawn's engine has taken input.
 *
 * Both are edges the hook service hands over: `agent:session` is the provider's own "my native session
 * exists", and a `start` from this spawn means its engine began a turn, so it has taken input. That holds
 * for a first turn given on the command line too, where the session was born `working` and the status
 * reading never changes (so `agent:status` publishes nothing for it).
 *
 * Everything is keyed on `sourceId`, the hook credentials this spawn was started with. A ptyId and a
 * conversationId are both stable across respawns, so they cannot tell a retired generation's late
 * event from the current one's — and a retired event that admitted the current spawn would publish
 * `live` for a session that never came back.
 */
export class LocalSessionAdmission {
  private state: 'pending' | 'ready' | Error = 'pending';
  private readonly waiters = new Set<{ resolve(): void; reject(error: Error): void }>();
  private readonly stopListening: () => void;
  private readonly stopInput: () => void;
  private inputTaken = false;
  private markInputTaken!: () => void;
  private readonly inputTakenEdge = new Promise<void>((resolve) => { this.markInputTaken = resolve; });

  /**
   * @param expectedNativeSessionId the session this spawn was told to resume. A provider that comes
   * back on a different one silently forked away from the history the reopen promised to preserve.
   */
  constructor(
    private readonly sessionId: string,
    /** The hook credentials this spawn was started with: the one key its events and its native input arrive under. */
    readonly sourceId: string,
    expectedNativeSessionId?: string | null,
    /** This spawn was given a first turn its engine reports with a native `start` (see `watchStartupTurn`). */
    private readonly firstTurnReported = false,
  ) {
    this.stopInput = agentHookService.on('agent:event', (event) => {
      if (event.sourceId !== sourceId || event.type !== 'start' || event.payload.origin === 'subagent') return;
      this.inputTaken = true;
      this.markInputTaken();
      this.stopInput();
    });
    this.stopListening = agentHookService.on('agent:session', (event) => {
      if (event.sourceId !== sourceId) return;
      if (this.state !== 'pending') return;
      if (expectedNativeSessionId && event.providerSessionId !== expectedNativeSessionId) {
        this.failAdmission(new Error(
          `Local session ${sessionId} resumed a different native session `
          + `(${event.providerSessionId}; expected ${expectedNativeSessionId})`,
        ));
        return;
      }
      this.state = 'ready';
      this.stopListening();
      for (const waiter of this.waiters) waiter.resolve();
      this.waiters.clear();
    });
  }

  /**
   * This spawn's engine reported a turn start of its own: it has taken input (a first turn given on the
   * command line included), so keystrokes reach its prompt. Sticky.
   */
  hasTakenInput(): boolean {
    return this.inputTaken;
  }

  /**
   * Resolves at that same edge. A start can land after a message was handed over (Qwen's SessionStart and
   * UserPromptSubmit are separate hooks), so a write already waiting
   * hears it instead of sitting out its deadline. Never resolves for a spawn that exits without one.
   */
  whenInputTaken(): Promise<void> {
    return this.inputTakenEdge;
  }

  /**
   * The engine still has its first turn to take. Until it does, a TUI that has drawn and gone quiet is not
   * ready: a TUI can clear what was typed into it when it starts the turn given on its command line (measured
   * on OpenCode 1.x, when its terminal still took `--prompt` and typed messages), so a message written then is lost — and was already counted as read.
   */
  awaitsFirstTurn(): boolean {
    return this.firstTurnReported && !this.inputTaken;
  }

  waitUntilReady(): Promise<void> {
    if (this.state instanceof Error) return Promise.reject(this.state);
    if (this.state === 'ready') return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failAdmission(new Error(`Local session ${this.sessionId} did not acknowledge its native session within 15000ms`));
      }, 15_000);
      this.waiters.add({
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
    });
  }

  /** This spawn's process is gone: nothing it posts afterwards belongs to whatever replaces it. */
  dispose(error = new Error(`Local session ${this.sessionId} exited before recovery admission`)): void {
    this.stopInput();
    this.failAdmission(error);
  }

  /** The admission itself failed (its process may still run): its waiters hear why. */
  private failAdmission(error: Error): void {
    this.stopListening();
    this.state = error;
    for (const waiter of this.waiters) waiter.reject(error);
    this.waiters.clear();
  }
}
