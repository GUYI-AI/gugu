import type { AppPolicy } from '@gugu/edition-api/contract/shared';
import { log } from '../session-extension-services';
import { holdAppPolicy } from './app-policy-source';
import { appsService } from './apps-root';
import { appsUseChanged } from './app-use-changed';

/** The account's answer changed. A withheld App stops as one the person switched off does; one given back starts. */
async function applyAppPolicy(): Promise<void> {
  const service = appsService();
  const installed = service.list().extensions.map((entry) => entry.manifest.id);
  for (const id of installed) service.policyChanged(id);
  await appsUseChanged(installed);
}

/** The host's entry hands the edition's answer in once; every later change is applied as it arrives. */
export function setAppPolicy(policy: AppPolicy): void {
  holdAppPolicy(policy);
  policy.subscribe(() => {
    void applyAppPolicy().catch((error: unknown) => log.warn('The account\'s App list could not be applied:', error));
  });
}
