import type { AppPolicy } from '@gugu/edition-api/contract/shared';
import { appsInventoryChangedChannel, appsQuitChangedChannel } from '@shared/extensions/marketEvents';
import { events, log } from '../session-extension-services';
import { holdAppPolicy } from './app-policy-source';
import { appsService } from './apps-root';
import { revokeAppPrograms } from './app-programs';
import { forgetQuit, quitApps, syncAppBackgrounds } from './app-background';
import { onAppWindow, refreshAppLists } from './app-window-link';
import { autoUpdateApps } from './auto-update-apps';

/**
 * The account's answer changed. A withheld App stops as one the person switched off does; every other one is brought
 * up again, so one given back starts. Nothing on disk changes, so it comes back as it was.
 */
async function applyAppPolicy(): Promise<void> {
  // The screens read the account's answer with the installed list, about Apps not installed too: always read again.
  events.emit(appsInventoryChangedChannel, {});
  const service = appsService();
  const installed = service.list().extensions.map((entry) => entry.manifest.id);
  const off = installed.filter((id) => service.withheld(id));
  for (const id of installed) service.policyChanged(id);
  for (const id of off) {
    void revokeAppPrograms(id).catch((error: unknown) => log.warn('App program did not stop after being withheld:', error));
    if (forgetQuit(id)) events.emit(appsQuitChangedChannel, { quit: quitApps() });
  }
  syncAppBackgrounds();
  for (const id of off) await onAppWindow({ kind: 'disable', appId: id });
  refreshAppLists();
  void autoUpdateApps();
}

/** The host's entry hands the edition's answer in once; every later change is applied as it arrives. */
export function setAppPolicy(policy: AppPolicy): void {
  holdAppPolicy(policy);
  policy.subscribe(() => {
    void applyAppPolicy().catch((error: unknown) => log.warn('The account\'s App list could not be applied:', error));
  });
}
