/**
 * A host a program in a sandboxed session reaches for: asked of the person as an approval in that session (Ask source
 * `sandbox-host`), answered from any surface that follows it.
 */
export interface SandboxHostAsk {
  host: string;
}
export const SANDBOX_HOST_ALLOW = 'allow';
export const SANDBOX_HOST_ALLOW_SESSION = 'allow_session';
export const SANDBOX_HOST_DECLINE = 'decline';

/** The host a session's approval asks about, when it is one (read on every surface from `Settlement.origin`). */
export function sandboxHostAskOf(origin: { source: string; payload?: unknown } | undefined): SandboxHostAsk | null {
  if (origin?.source !== 'sandbox-host') return null;
  const payload = origin.payload as Partial<SandboxHostAsk> | null;
  return payload && typeof payload.host === 'string' ? (payload as SandboxHostAsk) : null;
}
