/**
 * What the person's own accounts, settings and sign-ins may bring into an agent. One implementation per region
 * (`@gugu/core/region`).
 */
export type OwnAccounts = {
  /** `read()` where the person's own count; elsewhere nothing is read and the answer is `none`. */
  read<T>(read: () => Promise<T>, none: T): Promise<T>;
  /** Whether the API keys and endpoints of the person's shell reach an agent. */
  apiVars: boolean;
  /**
   * Takes out of `env` what a launch may not inherit and returns those names, for the launch to unset as well.
   * `connectionNames` are the variables a connection is made of.
   */
  strip(env: Record<string, string>, connectionNames: readonly string[]): string[];
  /** Throws where an account or interface of the person's own may not be added, chosen or signed in to. */
  assertAllowed(): void;
  /** The parts of a harness's configuration that may be copied in. */
  importGroups<G extends { id: string }>(groups: readonly G[]): readonly G[];
  /** Variables pinned in the settings document of a Claude Code session on a platform model. */
  settingsEnv: Readonly<Record<string, string>>;
};
