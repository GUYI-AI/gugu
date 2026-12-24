/**
 * What each harness needs to run inside the srt sandbox, measured harness by harness (12-24 fit report).
 *
 * Only data lives here: the wrapper (`session-runtime/acp-agents/sandbox`) reads it and never special-cases a
 * provider in code. A harness without an entry is `unsupported` with the reason shown beside the switch.
 */
export type AgentSandboxProfile =
  | {
      supported: true;
      /** Sites the harness needs besides the model endpoints found in its env (those are added per launch). */
      domains: readonly string[];
      /** Paths under the home directory the harness must read (install caches), relative to home. */
      homeRead?: readonly string[];
      /** Paths under the home directory the harness must write (its state), relative to home. */
      homeWrite?: readonly string[];
      /** Env the harness needs inside the sandbox (fixed values; per-launch paths are added by the wrapper). */
      env?: Readonly<Record<string, string>>;
    }
  | { supported: false; reason: 'needs-unix-sockets' | 'needs-account-login' | 'loopback-relay' | 'not-measured' };

const NODE_FETCH_PROXY = { NODE_USE_ENV_PROXY: '1' } as const;

const PROFILES: Readonly<Record<string, AgentSandboxProfile>> = {
  claude: { supported: true, domains: ['api.anthropic.com'] },
  codex: { supported: true, domains: ['api.openai.com', 'chatgpt.com'] },
  qwen: { supported: true, domains: [], env: NODE_FETCH_PROXY },
  codebuddy: { supported: true, domains: [], env: NODE_FETCH_PROXY },
  copilot: { supported: true, domains: ['api.githubcopilot.com'], homeRead: ['.cache/copilot'], env: NODE_FETCH_PROXY },
  opencode: { supported: true, domains: [], homeWrite: ['.local/share/opencode', '.local/state/opencode', '.config/opencode', '.cache/opencode'] },
  kilocode: { supported: true, domains: [], homeWrite: ['.local/share/kilo', '.local/state/kilo', '.config/kilo', '.cache/kilo'] },
  mimocode: { supported: true, domains: [], homeWrite: ['.local/share/mimocode', '.local/state/mimocode', '.config/mimocode', '.cache/mimocode'] },
  pi: { supported: true, domains: [], homeWrite: ['.pi'] },
  hermes: { supported: false, reason: 'needs-unix-sockets' },
  zcode: { supported: false, reason: 'needs-unix-sockets' },
  kiro: { supported: false, reason: 'needs-account-login' },
  antigravity: { supported: false, reason: 'needs-account-login' },
  dsh: { supported: false, reason: 'loopback-relay' },
};

export function agentSandboxProfile(providerId: string): AgentSandboxProfile {
  return PROFILES[providerId] ?? { supported: false, reason: 'not-measured' };
}
