import { appsInventoryChangedChannel, appsQuitChangedChannel } from '@shared/extensions/marketEvents';
import { events, log } from '../session-extension-services';
import { appsService } from './apps-root';
import { revokeAppPrograms } from './app-programs';
import { forgetQuit, quitApps, syncAppBackgrounds } from './app-background';
import { onAppWindow, refreshAppLists } from './app-window-link';
import { autoUpdateApps } from './auto-update-apps';

/**
 * Whether these Apps are used may have changed — the person's switch, or the account's answer: what runs of each follows.
 * One that is off stops, one that is on is brought up. Nothing on disk changes, so it comes back as it was.
 */
export async function appsUseChanged(ids: readonly string[]): Promise<void> {
  // The screens read the account's answer with the installed list, about Apps not installed too: always read again.
  events.emit(appsInventoryChangedChannel, {});
  const service = appsService();
  const off = ids.filter((id) => !service.isEnabled(id));
  for (const id of off) {
    void revokeAppPrograms(id).catch((error: unknown) => log.warn('App program did not stop after being switched off:', error));
    if (forgetQuit(id)) events.emit(appsQuitChangedChannel, { quit: quitApps() });
  }
  // 后台与**启用状态**同生死,不与 tab 同生死:停用即销毁,启用即拉起。
  syncAppBackgrounds();
  // Switched back on, it is brought up to date at once, as VS Code checks on an enablement change
  // (https://github.com/microsoft/vscode/blob/af18ca5130bd7164867b2784b3aba68b4de38116/src/vs/workbench/contrib/extensions/browser/extensionsWorkbenchService.ts#L1157-L1161 ).
  if (off.length < ids.length) void autoUpdateApps();
  for (const id of off) await onAppWindow({ kind: 'disable', appId: id });
  // 摩擦单 F87: who opens which group file changed with it — open group pages list again.
  refreshAppLists();
}
