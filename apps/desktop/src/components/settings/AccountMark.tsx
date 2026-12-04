import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';

/**
 * Each account a person signs in to, as people know it: the sign-in rows and the Subscriptions groups show the same
 * product name, maker and mark.
 */
const ACCOUNTS: Record<string, { product: string; maker: string; mark: string }> = {
  codex: { product: 'ChatGPT', maker: 'OpenAI', mark: 'openai' },
  claude: { product: 'Claude', maker: 'Anthropic', mark: 'claude' },
  // Gemini signs in through Antigravity, Google's agent.
  antigravity: { product: 'Gemini', maker: 'Google', mark: 'gemini' },
};

export function signInAccount(agent: string) {
  const entry = ACCOUNTS[agent];
  if (!entry) throw new Error(`No sign-in account for ${agent}`);
  return entry;
}

export function AccountMark({ agent }: { agent: string }) {
  const { mark, maker } = signInAccount(agent);
  return <span className="gg-account-mark" aria-hidden="true">
    {modelProviderIcon({ id: mark, name: maker, iconKey: mark })}
  </span>;
}
