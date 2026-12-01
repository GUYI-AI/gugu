import type { SessionShellPeer } from '@shared/lib/ipc/shell-port';

/** The one read session-agent-bindings needs from remoteHostsStore. */
interface DirectoryPeersSource {
  directoryPeers(): { peers: SessionShellPeer[] };
}

let remoteHosts: DirectoryPeersSource | null = null;

/**
 * remote-hosts-store hands its store in here as it creates it. This module sits between the two stores so that
 * session-agent-bindings reads the other machines' directory rows without importing remote-hosts-store
 * (which imports session-agent-bindings).
 */
export function attachRemoteHosts(store: DirectoryPeersSource): void {
  remoteHosts = store;
}

/**
 * The other machines' sessions on the session directory that carry an agent id (remoteHostsStore.directoryPeers).
 * Before remote-hosts-store has loaded there are no other machines: the same empty list its store starts with.
 */
export function remoteDirectoryPeers(): SessionShellPeer[] {
  return remoteHosts ? remoteHosts.directoryPeers().peers : [];
}
