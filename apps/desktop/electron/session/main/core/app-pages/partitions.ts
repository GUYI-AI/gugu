import type { Session } from 'electron';

/** What serving an extension needs. Read per request — see setupExtensionProtocol. */
export interface AppBundle {
  apiVersion?: number;
  extensionId: string;
  /** Absolute path of the installed bundle directory. */
  rootDir: string;
  /** Currently granted hosts, mirrored into the served CSP. */
  networkHosts: readonly string[];
  declaredHosts: readonly string[];
}

/**
 * The session behind one extension's sandbox: its own partition, its own
 * storage, and a network layer that only lets through the hosts its manifest
 * declared. A page cannot lift this — unlike the CSP it is served with, which
 * exists so the author sees the same rule as an error rather than a silence.
 * Refs #2374.
 */

type ConfiguredApp = {
  session: Session;
  /**
   * Replaced whenever the extension is reinstalled, upgraded, or its grants
   * change. Everything below reads it live rather than capturing it, so a
   * session that outlives one version does not keep enforcing that version's
   * rules or serving its files.
   */
  bundle: AppBundle;
};

export const configuredAppSessions = new Map<string, ConfiguredApp>();

/** Partitions hardened in this run — the attach gate admits no others. */
export function configuredAppIds(): ReadonlySet<string> {
  return new Set(configuredAppSessions.keys());
}

/**
 * The extension a webContents belongs to, by session identity rather than by
 * URL: a webContents reports its session the moment it attaches, while its URL
 * may still be empty that early.
 */
export function appIdForSession(candidate: Session): string | null {
  for (const [appId, entry] of configuredAppSessions) {
    if (entry.session === candidate) return appId;
  }
  return null;
}
