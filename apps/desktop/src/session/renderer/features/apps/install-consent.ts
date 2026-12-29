import {
  APP_CONSENT_ANSWER_EVENT,
  APP_CONSENT_EVENT,
  type InstallGrant,
  type AppConsentAnswerDetail,
  type AppConsentRequester,
  type AppConsentEventDetail,
  type AppInstallConsentRequest,
  type AppInstallConsentResult,
} from '@shared/extensions/host-actions';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { getLocaleSnapshot } from '@/i18n';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { localizedManifestText, localizedReleaseNotes } from '@shared/extensions/catalog';
import { installedHereLine } from '@/components/appBundle/installedHere';
import { computerNamed, consentPrompt, withMarketSource, type ConsentPrompt } from './app-consent';

/**
 * An install's consent, as the person sees it — one wording and one sheet for every install that asks: a request from
 * the desktop's main process (host-action-handlers.ts) and the phone's own install of a chat package (L9) alike.
 */

/** What a consent is about. The desktop's request also names the unpacked folder; the words never depend on it. */
export type InstallConsentAsk = Omit<AppInstallConsentRequest, 'sourceDir'>;

/**
 * The words: what it may do (`consentPrompt`), and where it came from — for a package from a chat who sent it (and whom it
 * would replace), for one from the market that it came from there.
 */
export function installConsentPrompt(
  request: InstallConsentAsk,
  manifest: ExtensionManifest,
  /** A phone's own Apps stay on that phone; a computer's install follows the account to the person's other computers. */
  onPhoneItself = false
): ConsentPrompt {
  const locale = getLocaleSnapshot().resolvedLocale;
  const asked = consentPrompt(request.installed, request.revokedPermissions, manifest, translateSessionMessage, locale, request.market && localizedReleaseNotes(request.market, locale), request.machine);
  if (request.removeVariant) {
    const values = { variant: request.removeVariant.name, name: localizedManifestText(manifest, locale).name, computer: computerNamed(translateSessionMessage, request.machine) };
    return { title: translateSessionMessage('apps.removeVariantTitle', values),
      description: `${translateSessionMessage(request.removeVariant.active ? 'apps.removeActiveVariantBody' : 'apps.removeVariantBody', values)}${request.removeVariant.active ? `\n\n${asked.description}` : ''}`,
      confirmLabel: translateSessionMessage('apps.removeVariantConfirm'), ...(request.removeVariant.active && asked.details ? { details: asked.details } : {}), variant: 'default' };
  }
  const reach = request.installed || onPhoneItself ? asked : { ...asked, description: `${translateSessionMessage('apps.consentOtherComputers')}\n\n${asked.description}` };
  const prompt = request.market ? withMarketSource(reach, translateSessionMessage) : reach;
  if (request.attachment) {
    // Whoever sent it may be gone (an agent whose profile was rebuilt): say so, not an empty name (摩擦单 F30).
    const from = request.attachment.from.trim() || translateSessionMessage('apps.consentFromDeletedAgent');
    // 摩擦单 F66: another publisher's App under the id of one installed here — said first, by name.
    const replaces = request.attachment.replaces;
    // The one it would replace is on the computer it installs on (another one, named, when asked from here for it).
    const computer = computerNamed(translateSessionMessage, request.machine);
    // One from the market or a folder (E-05): what is here, said as the card says it, and that this version replaces it.
    const over = request.attachment.over
    const other = over
      ? `${installedHereLine(over.from, over.version, request.machine)}${translateSessionMessage('apps.consentReplacesOver', { from })}\n\n`
      : replaces === undefined
        ? ''
        : `${
            replaces?.trim()
              ? translateSessionMessage('apps.consentOtherPublisher', { from, was: replaces.trim(), computer })
              : translateSessionMessage('apps.consentOtherPublisherUnknown', { from, computer })
          }\n\n`;
    prompt.description = `${other}${translateSessionMessage('apps.consentFromAttachment', { from })}\n\n${prompt.description}`;
  }
  // D-31 An agent asked for it: who, first — 「〈agent〉要装 X」, as a card says who sent it (F30).
  if (request.requester) {
    prompt.title = translateSessionMessage('apps.installConfirmTitleBy', { agent: request.requester.name, name: localizedManifestText(manifest, locale).name });
  }
  return prompt;
}

/**
 * 摩擦单 F6: asked where the person is — the shell's consent sheet (ExtensionConsentSheet), over whatever view is on
 * screen — and answered within `timeoutMs` (the human window, INSTALL_CONSENT_HUMAN_WINDOW_MS), or it times out and the
 * sheet closes. Null when no shell drew it (the session page on its own): the caller then asks its own way, in the same window.
 */
export function askInShell(
  prompt: ConsentPrompt,
  requestId: string,
  timeoutMs: number,
  /** What it gives where it lands (`InstallGrant`), said on the sheet; absent: it gives agents no tools. */
  given?: InstallGrant,
  /** D-31: the agent that asked for it. */
  requester?: AppConsentRequester,
  /** D-31: the computer it installs on, when that is not this one. */
  machine?: string
): Promise<AppInstallConsentResult> | null {
  const ask: Extract<AppConsentEventDetail, { type: 'ask' }> = {
    type: 'ask',
    requestId,
    title: prompt.title,
    description: prompt.description,
    ...(prompt.details ? { details: prompt.details } : {}),
    ...(given ? { given } : {}),
    ...(requester ? { requester } : {}),
    ...(machine ? { machine } : {}),
    confirmLabel: prompt.confirmLabel,
    ...(prompt.cancelLabel ? { cancelLabel: prompt.cancelLabel } : {}),
    shown: false,
  };
  window.dispatchEvent(new CustomEvent(APP_CONSENT_EVENT, { detail: ask }));
  if (!ask.shown) return null;
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener(APP_CONSENT_ANSWER_EVENT, onAnswer);
      window.removeEventListener(APP_CONSENT_EVENT, onClosed);
      clearTimeout(timer);
    };
    const onAnswer = (event: Event) => {
      const answer = (event as CustomEvent<AppConsentAnswerDetail>).detail;
      if (answer?.requestId !== requestId) return;
      done();
      resolve({ outcome: answer.outcome });
    };
    // D-31 Answered on another surface (closeInstallConsent): not answered here.
    const onClosed = (event: Event) => {
      const detail = (event as CustomEvent<AppConsentEventDetail>).detail;
      if (detail?.type !== 'close' || detail.requestId !== requestId) return;
      done();
      resolve({ outcome: 'timeout' });
    };
    const timer = setTimeout(() => {
      done();
      const close: AppConsentEventDetail = { type: 'close', requestId };
      window.dispatchEvent(new CustomEvent(APP_CONSENT_EVENT, { detail: close }));
      resolve({ outcome: 'timeout' });
    }, timeoutMs);
    window.addEventListener(APP_CONSENT_ANSWER_EVENT, onAnswer);
    window.addEventListener(APP_CONSENT_EVENT, onClosed);
  });
}

/** D-31 Close this window's sheet for an ask answered elsewhere (main: `EXTENSION_INSTALL_CONSENT_CLOSE_METHOD`). */
export function closeInShell(requestId: string): void {
  const close: AppConsentEventDetail = { type: 'close', requestId };
  window.dispatchEvent(new CustomEvent(APP_CONSENT_EVENT, { detail: close }));
}
