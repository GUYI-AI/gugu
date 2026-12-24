import type { AppPolicy } from '@gugu/edition-api/contract/shared';
import { appsInventoryChangedChannel, appsPolicyChangedChannel, appsQuitChangedChannel } from '@shared/extensions/marketEvents';
import { events, log } from '../session-extension-services';
import { holdAppPolicy } from './app-policy-source';
import { appsService } from './apps-root';
import { revokeAppPrograms } from './app-programs';
import { forgetQuit, quitApps, syncAppBackgrounds } from './app-background';
import { onAppWindow, refreshAppLists } from './app-window-link';
import { autoUpdateApps } from './auto-update-apps';

/** The installed Apps this process last acted on as withheld. */
let withheld = new Set<string>();

/**
 * The account's answer changed. An App newly withheld stops as one the person switched off does; one given back
 * starts again. Nothing on disk changes, so it comes back as it was.
 */
async function applyAppPolicy(): Promise<void> {
  events.emit(appsPolicyChangedChannel, {});
  const service = appsService();
  const installed = service.list().extensions.map((entry) => entry.manifest.id);
  const now = new Set(installed.filter((id) => service.withheld(id)));
  const changed = installed.filter((id) => now.has(id) !== withheld.has(id));
  withheld = now;
  if (changed.length === 0) return;
  for (const id of changed) {
    service.policyChanged(id);
    if (now.has(id)) {
      void revokeAppPrograms(id).catch((error: unknown) => log.warn('App program did not stop after being withheld:', error));
      if (forgetQuit(id)) events.emit(appsQuitChangedChannel, { quit: quitApps() });
    }
  }
  syncAppBackgrounds();
  for (const id of changed) {
    if (now.has(id)) await onAppWindow({ kind: 'disable', appId: id });
    events.emit(appsInventoryChangedChannel, { extensionId: id });
  }
  refreshAppLists();
  if (changed.some((id) => !now.has(id))) void autoUpdateApps();
}

/** The host's entry hands the edition's answer in once; every later change is applied as it arrives. */
export function setAppPolicy(policy: AppPolicy): void {
  holdAppPolicy(policy);
  policy.subscribe(() => {
    void applyAppPolicy().catch((error: unknown) => log.warn('The account\'s App list could not be applied:', error));
  });
}
