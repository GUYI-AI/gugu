import { PASSWORD_ASK_REJECT, passwordRunCodesNotice, passwordRunVisible, type PasswordRequestView } from '@gugu/core/shared/passwordBetaProtocol';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';

/**
 * How a surface without the password card (the phone, for now) words an Agent's password request (`password` Ask): who
 * asks to save or fill for which website (a run: its name, and who asks), that it is handled on a computer, and its one answer, 「拒绝」 (this request only).
 */
export function passwordAskWords(
  view: PasswordRequestView,
  translate: (key: SessionMessageLookupKey, params?: Readonly<Record<string, string | number>>) => string,
): { title: string; description: string; label: (optionId: string) => string | undefined } {
  const site = (() => { try { return new URL(view.origin).host; } catch { return view.origin; } })();
  // A run's name drawn as it is, naming any character shown as a code, as on the computer's card.
  const name = view.kind === 'run' ? passwordRunVisible(view.name, 'words') : undefined;
  const notice = name ? passwordRunCodesNotice(name.codes, translate) : null;
  return {
    title: name ? name.text
      : translate(view.kind === 'save' ? 'password.askSaveBand' : 'password.askFillBand', { agent: view.agentName, site }),
    description: view.kind === 'run' ? [notice, translate('password.askRunBand', { agent: view.agentName })].filter(Boolean).join('\n') : translate('password.askOnComputer'),
    label: (optionId) => optionId === PASSWORD_ASK_REJECT ? translate('composer.rejectOnce') : undefined,
  };
}
