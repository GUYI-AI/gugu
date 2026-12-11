import { codexDeviceSignInAttempts, type CodexSignInPrincipal } from './codex-device-attempt';

// Not a device RPC result. The authenticated, live asker adapter consumes these frames
// before its normal handler/queue and must never fall back to that path or to HTTP.
export const CODEX_DEVICE_SIGN_IN_CHANNEL = 'codex.device-sign-in';
export const CODEX_DEVICE_SIGN_IN_REPLY = 'codex.device-sign-in.reply';
type VerifiedRoute = CodexSignInPrincipal & {
  current: () => boolean;
  sendLive: (frame: unknown) => Promise<void>;
};
type Request = { requestId: string; type: 'start'; recipientKey: string }
  | { requestId: string; type: 'status' | 'cancel'; attemptId: string };
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
function read(value: unknown): Request | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3) return;
  const { type, requestId, recipientKey, attemptId } = value as Record<string, unknown>;
  if (typeof requestId !== 'string' || !uuid.test(requestId)) return;
  if (type === 'start' && typeof recipientKey === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(recipientKey))
    return { requestId, type, recipientKey };
  if ((type === 'status' || type === 'cancel') && typeof attemptId === 'string' && uuid.test(attemptId))
    return { requestId, type, attemptId };
}

type AttemptDeps = Parameters<typeof codexDeviceSignInAttempts>[0];
export type CodexDeviceSignInRelayDeps = Pick<AttemptDeps, 'authority' | 'run' | 'now'> & {
  // Bind the response to the one ephemeral receive key from start. Only ciphertext can reach the broker.
  seal: (publicKey: string, value: unknown) => Promise<string>;
};

export function codexDeviceSignInRelay(deps: CodexDeviceSignInRelayDeps) {
  let bound: (CodexSignInPrincipal & { key: string; route: VerifiedRoute; terminal: boolean; pending: boolean }) | undefined;
  const same = (a: CodexSignInPrincipal, b: CodexSignInPrincipal) =>
    a.owner === b.owner && a.device === b.device && a.requester === b.requester;
  async function owns(principal: CodexSignInPrincipal) {
    const actual = await deps.authority();
    return !!actual && actual.owner === principal.owner && actual.device === principal.device;
  }
  async function sealed(to: NonNullable<typeof bound>, type: string, value: unknown) {
    const live = () => bound === to && to.route.current() && (type !== 'challenge' || to.pending);
    if (!await owns(to) || !live()) throw new Error('codex_sign_in_unavailable');
    const box = await deps.seal(to.key, value);
    if (!await owns(to) || !live()) throw new Error('codex_sign_in_unavailable');
    await to.route.sendLive({ type, box });
  }
  const state = codexDeviceSignInAttempts({
    ...deps,
    deliver: async (principal, challenge) => {
      const to = bound;
      if (!to || to.terminal || !same(to, principal)) throw new Error('codex_sign_in_unavailable');
      await sealed(to, 'challenge', challenge);
    },
    update: (principal, view) => {
      const to = bound;
      if (!to || !same(to, principal)) return;
      to.terminal = view.phase === 'complete' || view.phase === 'failed' || view.phase === 'cancelled' || view.phase === 'expired';
      to.pending = view.phase === 'waiting';
      if (view.clear) {
        const { attemptId, phase, clear, expiresAt } = view;
        if (to.route.current()) void to.route.sendLive({ type: 'phase', attemptId, phase, clear, expiresAt }).catch(() => undefined);
      }
    },
  });
  return {
    async receive(route: VerifiedRoute, value: unknown) {
      const request = read(value);
      if (!request || !await owns(route) || !route.current()) return;
      if (request.type === 'start' && (!bound || bound.terminal)) {
        const { owner, device, requester } = route;
        bound = { owner, device, requester, key: request.recipientKey, route, terminal: false, pending: false };
      }
      const to = bound;
      if (!to || !same(to, route) || (request.type === 'start' && to.key !== request.recipientKey)) return;
      if (request.type === 'start') to.route = route; // Rejoin only with the initially bound public key.
      else if (to.route !== route) return;
      const status = request.type === 'start' ? await state.start(to)
        : request.type === 'status' ? await state.status(to, request.attemptId) : await state.cancel(to, request.attemptId);
      if (status) await sealed(to, 'result', { requestId: request.requestId, status }).catch(() => undefined);
    },
    dispose() { bound = undefined; state.dispose(); },
  };
}
