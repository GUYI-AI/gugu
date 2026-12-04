import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';

/** The maker's mark for each account a person signs in to: the sign-in rows and the Subscriptions groups show the same one. */
const MARKS: Record<string, { mark: string; maker: string }> = {
  codex: { mark: 'openai', maker: 'OpenAI' },
  claude: { mark: 'claude', maker: 'Anthropic' },
  // Gemini signs in through Antigravity.
  antigravity: { mark: 'gemini', maker: 'Google' },
};

export function AccountMark({ agent }: { agent: string }) {
  const entry = MARKS[agent];
  if (!entry) throw new Error(`No account mark for ${agent}`);
  return <span className="gg-account-mark" aria-hidden="true">
    {modelProviderIcon({ id: entry.mark, name: entry.maker, iconKey: entry.mark })}
  </span>;
}
