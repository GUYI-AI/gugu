// Narrow host-side Codex app-server device authorization. Terminal login and generic RPC are separate.
type DriverEvents = {
  signal: AbortSignal;
  challenge: (url: unknown, code: unknown) => void;
  consumed: () => void;
};
type Request =
  | { method: 'account/login/start'; params: { type: 'chatgptDeviceCode' } }
  | { method: 'account/login/cancel'; params: { loginId: string } }
  | { method: 'account/read'; params: { refreshToken: false } };
export type CodexDeviceLoginPort = {
  request: (request: Request) => Promise<unknown>;
  onLoginCompleted: (callback: (value: unknown) => void) => () => void;
};
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
const FAILED = 'codex_device_sign_in_failed';

export async function authorizeCodexDevice(port: CodexDeviceLoginPort, events: DriverEvents): Promise<{ email: unknown }> {
  let loginId: string | undefined;
  let priorId: string | undefined;
  let priorSuccess = false;
  const complete = Promise.withResolvers<boolean>();
  const release = port.onLoginCompleted(value => {
    const params = record(value);
    if (!params || typeof params.loginId !== 'string' || typeof params.success !== 'boolean') return;
    if (loginId === params.loginId) complete.resolve(params.success);
    else if (!loginId) { priorId = params.loginId; priorSuccess = params.success; }
  });
  const cancel = () => {
    if (loginId) void port.request({ method: 'account/login/cancel', params: { loginId } }).catch(() => undefined);
    complete.resolve(false);
  };
  events.signal.addEventListener('abort', cancel, { once: true });
  try {
    if (events.signal.aborted) throw new Error(FAILED);
    const started = record(await port.request({ method: 'account/login/start', params: { type: 'chatgptDeviceCode' } }));
    if (!started || started.type !== 'chatgptDeviceCode' || typeof started.loginId !== 'string' || !/^[\da-f-]{36}$/i.test(started.loginId)) throw new Error(FAILED);
    loginId = started.loginId;
    if (events.signal.aborted) {
      cancel();
      throw new Error(FAILED);
    }
    if (priorId === loginId) complete.resolve(priorSuccess);
    else events.challenge(started.verificationUrl, started.userCode);
    const succeeded = await complete.promise;
    events.consumed();
    if (!succeeded || events.signal.aborted) throw new Error(FAILED);
    const account = record(record(await port.request({ method: 'account/read', params: { refreshToken: false } }))?.account);
    if (account?.type !== 'chatgpt' || events.signal.aborted) throw new Error(FAILED);
    return { email: account.email };
  } catch {
    throw new Error(FAILED);
  } finally {
    release();
    events.signal.removeEventListener('abort', cancel);
  }
}
