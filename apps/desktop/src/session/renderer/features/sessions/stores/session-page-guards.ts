import type { Session } from '@shared/core/sessions/sessions';
import type { SessionFailure } from './session-failure';
import type {
  SessionPageStore,
  UnprovisionedSessionPhase,
  UnregisteredSessionPhase,
} from './session-store';

// State guards over a SessionPageStore. They only read `state`/`data`, so they live in a leaf module: readers that
// narrow a store (pr-store, session-selectors) need not load session-store and the view-model graph behind it.

type UnregisteredSession = SessionPageStore & {
  state: 'unregistered';
  phase: UnregisteredSessionPhase;
  failure: SessionFailure | undefined;
};

type UnprovisionedSession = SessionPageStore & {
  state: 'unprovisioned';
  phase: UnprovisionedSessionPhase;
  failure: SessionFailure | undefined;
};

export function isUnregistered(t: SessionPageStore): t is UnregisteredSession {
  return t.state === 'unregistered';
}

export function isRegistered(
  t: SessionPageStore
): t is SessionPageStore & { state: 'unprovisioned' | 'provisioned' } {
  return t.state !== 'unregistered';
}

export function isUnprovisioned(t: SessionPageStore): t is UnprovisionedSession {
  return t.state === 'unprovisioned';
}

export function isProvisioned(
  t: SessionPageStore
): t is SessionPageStore & { state: 'provisioned'; workspaceId: string } {
  return t.state === 'provisioned';
}

/** The session record when registered (unprovisioned or provisioned); `undefined` when unregistered. */
export function registeredSessionData(store: SessionPageStore): Session | undefined {
  return isRegistered(store) ? store.data : undefined;
}

// A failed preparation keeps the page in its workspace gate until a retry mounts it.
export function hasWorkspaceFailure(store: SessionPageStore | undefined): boolean {
  return store?.state === 'unprovisioned' && store.failure !== undefined;
}
