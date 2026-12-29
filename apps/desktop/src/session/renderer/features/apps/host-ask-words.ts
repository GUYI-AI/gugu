import type { ComposerPermissionRequest } from '@gugu/session-ui/react/components';
import { appInstallAskOf } from '@shared/extensions/host-actions';
import { deviceCapabilityAskOf } from '@shared/device-capability-ask';
import { SANDBOX_HOST_ALLOW, SANDBOX_HOST_ALLOW_SESSION, SANDBOX_HOST_DECLINE, sandboxHostAskOf, type SandboxHostAsk } from '@shared/sandbox-host-ask';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import { appInstallWords } from './app-install-approval';
import { deviceCapabilityWords } from './device-capability-approval';

type Translate = (key: SessionMessageLookupKey, params?: Readonly<Record<string, string | number>>) => string;

const HOST_LABELS: Readonly<Record<string, SessionMessageLookupKey>> = {
  [SANDBOX_HOST_ALLOW]: 'sandbox.hostAllow',
  [SANDBOX_HOST_ALLOW_SESSION]: 'sandbox.hostAllowSession',
  [SANDBOX_HOST_DECLINE]: 'sandbox.hostDecline',
};

const sandboxHostWords = ({ host }: SandboxHostAsk, translate: Translate) => ({
  title: translate('sandbox.hostAskBand', { host }),
  label: (optionId: string) => HOST_LABELS[optionId] && translate(HOST_LABELS[optionId]),
});

/** How a surface's approval band words the host's own approvals; null: it is not one, and shows as it came. */
export function hostAskWords(
  origin: { source: string; payload?: unknown } | undefined,
  translate: Translate,
  machine?: string
): { title: string; label: (optionId: string) => string | undefined; about?: ComposerPermissionRequest['about'] } | null {
  const install = appInstallAskOf(origin);
  if (install) return { ...appInstallWords(install, translate, machine), about: 'app' };
  const capability = deviceCapabilityAskOf(origin);
  if (capability) return { ...deviceCapabilityWords(capability, translate, machine), about: 'device' };
  const host = sandboxHostAskOf(origin);
  return host && sandboxHostWords(host, translate);
}
