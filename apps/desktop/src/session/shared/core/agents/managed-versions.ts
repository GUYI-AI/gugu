/** Exact mise installation versions, including any pinned distribution suffix. `inUse`: old versions a live
 * process still runs from, kept until the next launch or upgrade cleans them up. */
export type ManagedAgentVersions = { currentVersion: string; versions: string[]; inUse: string[] };
export type ManagedAgentVersionCleanup = {
  snapshot: ManagedAgentVersions;
  removed: string[];
  failed: Array<{ version: string; error: string }>;
  /** Old versions published before the session registry, kept until a launch may remove them (@@@unregistered-transition). */
  unregisteredKept: string[];
};
