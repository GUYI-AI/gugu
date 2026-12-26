import { PASSWORD_ASK_REJECT, type PasswordRequestView, type PasswordRunRequest } from '@gugu/core/shared/passwordBetaProtocol';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';

/**
 * How a surface without the password card (the phone, for now) words an Agent's request to save or fill a password
 * (`password` Ask): who asks, for which website, that it is handled on a computer, and its one answer, 「拒绝」 (this
 * request only). A run is shown as its card everywhere.
 */
export function passwordAskWords(
  view: Exclude<PasswordRequestView, PasswordRunRequest>,
  translate: (key: SessionMessageLookupKey, params?: Readonly<Record<string, string | number>>) => string,
): { title: string; description: string; label: (optionId: string) => string | undefined } {
  const site = (() => { try { return new URL(view.origin).host; } catch { return view.origin; } })();
  return {
    title: translate(view.kind === 'save' ? 'password.askSaveBand' : 'password.askFillBand', { agent: view.agentName, site }),
    description: translate('password.askOnComputer'),
    label: (optionId) => optionId === PASSWORD_ASK_REJECT ? translate('composer.rejectOnce') : undefined,
  };
}
