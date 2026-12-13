import { hasWorkspaceFailure } from './stores/session-page-guards';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { hostStatusLabel, machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status';
import { machineLinkState } from '@renderer/lib/machine-clients';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { workspaceReachLabel } from './workspace-backend/workspace-surface';
import type { SessionPageStore } from './stores/session-store';

/**
 * Preparation screens and action notifications name the same unavailable machine, while its line is not open, with the
 * sidebar dot's own sentence for its state (connecting, reconnecting, offline, sign-in, too old: `hostStatusLabel`).
 * An unavailable directory entry does not prove the machine is offline.
 */
export function machineUnavailableLabel(projectId: string): string | null {
  const reason = workspaceReachLabel(projectId);
  if (reason) return reason;
  const machine = machineRegistry.machineOf(projectId);
  if (!machine) return null;
  // Read before the link: the store mirrors the link in an observable, so reactions re-run when it opens or drops.
  const state = remoteHostsStore.connectionState(machine);
  if (machineLinkState(machine) === 'open') return null;
  const device = remoteHostsStore.device(machine);
  const label = device?.label ?? machine;
  if (state === null || state === 'reconnecting') return machineUnavailableReason(state, label, translateSessionMessage);
  return hostStatusLabel(state, label, device?.lastSeenAt,
    Date.now(), translateSessionMessage, device?.signInExpiredAt);
}

/**
 * A session listed here whose workspace is not there yet opens as its usual page when there is something to draw: its
 * machine does not answer (owner 11-24: one page, the machine's state in its strip; its conversation reads the record),
 * or this page created it and it is being created or prepared (`bornHere`: its first message is drawn from the send, its
 * conversation opens nothing until it is prepared, @@@creation-before-the-host). The workspace's own tabs wait (PaneContent
 * `conversationsOnly`). Any other session being prepared says so; a project that never mounted has no session to draw.
 */
export function drawnWithoutWorkspace(store: SessionPageStore | undefined): boolean {
  if (!store || store.data.archivedAt) return false;
  if (store.state === 'unregistered') return store.bornHere && store.phase === 'creating';
  return store.state === 'unprovisioned'
    && ((store.bornHere && store.phase === 'provision' && !hasWorkspaceFailure(store)) || machineUnavailableLabel(store.data.projectId) !== null);
}
