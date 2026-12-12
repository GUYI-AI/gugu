/**
 * The edge at which a terminal session's delivery channel came up: the host's channel hooks (a Claude TUI's gugu MCP
 * listed its tools, a Codex thread exists, an OpenCode-family serve or Droid daemon published its claim, a local-session PTY
 * bound its identity) — never the inbox kicks that share
 * their callback. Kept until that engine ends, so a channel stage that starts waiting after the edge still sees it.
 */
const live = new Set<string>();
const waiting = new Map<string, Set<(error?: Error) => void>>();

function settle(sessionId: string, error?: Error): void {
  const wake = waiting.get(sessionId);
  waiting.delete(sessionId);
  for (const done of wake ?? []) done(error);
}

export function markDeliveryLive(sessionId: string): void {
  live.add(sessionId);
  settle(sessionId);
}

/** The channel will not come up for this engine (its readiness is overdue): a waiting channel stage fails with it. */
export function failDeliveryLive(sessionId: string, error: Error): void {
  if (!live.has(sessionId)) settle(sessionId, error);
}

export function clearDeliveryLive(sessionId: string): void {
  live.delete(sessionId);
}

export function untilDeliveryLive(sessionId: string, signal: AbortSignal): Promise<void> {
  if (live.has(sessionId)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const waiters = waiting.get(sessionId) ?? waiting.set(sessionId, new Set()).get(sessionId)!;
    const done = (error?: Error) => { signal.removeEventListener('abort', abort); if (error) reject(error); else resolve(); };
    const abort = () => { waiters.delete(done); reject(signal.reason); };
    waiters.add(done);
    signal.addEventListener('abort', abort, { once: true });
  });
}
