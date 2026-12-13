import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';
import { signInAccount } from './sign-in-accounts';

/** The maker's mark for an account a person signs in to (see `signInAccount`). */
export function AccountMark({ agent }: { agent: string }) {
  const { mark, maker } = signInAccount(agent);
  return <span className="gg-account-mark" aria-hidden="true">
    {modelProviderIcon({ id: mark, name: maker, iconKey: mark })}
  </span>;
}
