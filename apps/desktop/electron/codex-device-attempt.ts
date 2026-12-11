import { randomUUID } from 'node:crypto';

const DEVICE_PAGE = 'https://auth.openai.com/codex/device';
const DISPLAY_LIMIT_MS = 15 * 60_000;

type Scope = { owner: string; device: string };
export type CodexSignInPrincipal = Scope & { requester: string };
type Terminal = 'complete' | 'cancelled' | 'expired' | 'failed';
type State = 'starting' | 'waiting' | 'verifying' | Terminal;
type Display = { verificationUrl: typeof DEVICE_PAGE; userCode: string };
type Account = { email: string };
type Status = {
  attemptId: string; phase: State; expiresAt: number; clear: boolean; account?: Account;
};
type Attempt = {
  id: string;
  principal: CodexSignInPrincipal;
  abort: AbortController;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  phase: State;
  display?: Display;
  account?: Account;
  delivered: boolean;
};
type Deps = {
  // Must resolve the *current* owner and target from the authenticated host, never an envelope field.
  authority: () => Promise<Scope | null>;
  run: (input: { signal: AbortSignal; isAuthorized: () => Promise<boolean>; challenge: (url: unknown, code: unknown) => void; consumed: () => void }) => Promise<{ email: unknown }>;
  // These two outputs go to the separate authenticated non-caching transport.
  deliver: (principal: CodexSignInPrincipal, display: Display & { attemptId: string; expiresAt: number }) => Promise<void>;
  update: (principal: CodexSignInPrincipal, status: Status) => void;
  now?: () => number;
};

function same(a: CodexSignInPrincipal, b: CodexSignInPrincipal) {
  return a.owner === b.owner && a.device === b.device && a.requester === b.requester;
}

function accountEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^\p{C}\s@]+@[^\p{C}\s@]+\.[^\p{C}\s@]+$/u.test(value);
}

export function codexDeviceSignInAttempts(deps: Deps) {
  const now = deps.now ?? Date.now;
  let current: Attempt | undefined;
  let closed = false;
  const statusOf = (a: Attempt): Status => ({
    attemptId: a.id, phase: a.phase, expiresAt: a.expiresAt, clear: a.phase !== 'waiting',
    ...(a.account ? { account: a.account } : {}),
  });
  const live = (a: Attempt) => !closed && current === a && !a.abort.signal.aborted;
  const authority = async (principal: CodexSignInPrincipal) => {
    if (closed) return false;
    try {
      const actual = await deps.authority();
      if (current && (!actual || current.principal.owner !== actual.owner || current.principal.device !== actual.device)) {
        finish(current, 'cancelled', false);
        current = undefined;
      }
      return !closed && actual?.owner === principal.owner && actual.device === principal.device;
    } catch {
      if (current) finish(current, 'cancelled', false);
      current = undefined;
      return false;
    }
  };
  function finish(a: Attempt, phase: Terminal, notify = true) {
    a.display = undefined;
    a.phase = phase;
    a.abort.abort();
    clearTimeout(a.timer);
    if (notify) update(a);
  }
  function update(a: Attempt) {
    try { deps.update(a.principal, statusOf(a)); } catch { /* no replay or raw transport diagnostics */ }
  }
  const expire = (a: Attempt) => {
    if (live(a) && now() >= a.expiresAt) finish(a, 'expired');
  };
  const waiting = async (a: Attempt, url: unknown, code: unknown) => {
    if (!live(a) || a.phase !== 'starting') return;
    if (url !== DEVICE_PAGE || typeof code !== 'string' || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
      finish(a, 'failed'); return;
    }
    if (!await authority(a.principal) || !live(a) || a.phase !== 'starting') return;
    expire(a);
    if (!live(a)) return;
    a.display = { verificationUrl: url, userCode: code };
    a.phase = 'waiting';
    update(a);
    await deliver(a);
  };
  async function deliver(a: Attempt) {
    if (!await authority(a.principal) || !live(a)) return;
    expire(a);
    if (!a.display || a.delivered || !live(a)) return;
    a.delivered = true;
    try {
      await deps.deliver(a.principal, { ...a.display, attemptId: a.id, expiresAt: a.expiresAt });
    } catch { if (live(a) && a.phase === 'waiting') a.delivered = false; }
  }
  async function run(a: Attempt) {
    try {
      const account = await deps.run({
        signal: a.abort.signal,
        isAuthorized: async () => live(a) && await authority(a.principal) && live(a),
        challenge: (url, code) => { void waiting(a, url, code).catch(() => { if (live(a)) finish(a, 'failed'); }); },
        consumed: () => {
          if (!live(a)) return;
          a.display = undefined;
          a.phase = 'verifying';
          update(a);
        },
      });
      if (!await authority(a.principal) || !live(a)) return;
      expire(a);
      if (!live(a)) return;
      if (!accountEmail(account.email)) return finish(a, 'failed');
      a.account = { email: account.email };
      finish(a, 'complete');
    } catch { if (live(a)) finish(a, 'failed'); }
  }
  return {
    async start(principal: CodexSignInPrincipal): Promise<Status | null> {
      if (!await authority(principal)) return null;
      if (current) {
        expire(current);
        if (live(current)) {
          if (!same(current.principal, principal)) return null;
          void deliver(current);
          return statusOf(current);
        }
      }
      const expiresAt = now() + DISPLAY_LIMIT_MS;
      const a: Attempt = {
        id: randomUUID(), principal: { ...principal }, abort: new AbortController(), expiresAt,
        timer: setTimeout(() => expire(a), DISPLAY_LIMIT_MS), phase: 'starting', delivered: false,
      };
      a.timer.unref();
      current = a;
      void run(a);
      return statusOf(a);
    },
    async status(principal: CodexSignInPrincipal, attemptId: string): Promise<Status | null> {
      if (!await authority(principal)) return null;
      const a = current;
      if (!a || a.id !== attemptId || !same(a.principal, principal)) return null;
      expire(a);
      return statusOf(a);
    },
    async cancel(principal: CodexSignInPrincipal, attemptId: string): Promise<Status | null> {
      if (!await authority(principal)) return null;
      const a = current;
      if (!a || a.id !== attemptId || !same(a.principal, principal)) return null;
      expire(a);
      if (live(a)) finish(a, 'cancelled');
      return statusOf(a);
    },
    dispose() {
      closed = true;
      if (current) finish(current, 'cancelled', false);
      current = undefined;
    },
  };
}
