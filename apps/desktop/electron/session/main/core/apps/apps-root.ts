import { APP_INSTALL_DIRECTORY } from '../../migrations/app-install-directory';
import { app } from 'electron';
import { resetWindowApps } from './app-window-state';
import { AppsService } from './apps-service';
import { appRefusals } from './app-policy-source';
import { accountProcessModeOn } from '../../../../../shared/account-process-mode';
import { sessionDataDirFor } from '../../../../../shared/session-layout';
import { appDataDir } from './app-data';
import { dataPath } from '@gugu/core/local/state/localData';

/**
 * Where installed Apps live on this machine, and the app-wide
 * service reading that directory. Kept apart from apps-service.ts so the
 * service itself stays free of electron and unit-testable against a temp dir.
 *
 * Resolution is lazy on purpose: the host repoints userData during
 * [APP-BOOTSTRAP] (see embedded-boot.ts), so reading it at module load would
 * capture the pre-repoint path. Refs #2374.
 */
let windowAccount: { accountId: string } | null | undefined = accountProcessModeOn() ? null : undefined;
let service: AppsService | null = null;

/** A selection lasts until a different account is shown, even if the same person returns later. */
export function windowAppSelection(): { accountId: string } | null {
  return windowAccount ?? null;
}

/** Only the desktop drawing another process's Apps selects a directory. A session host already runs there. */
export function selectWindowApps(accountId: string | null): boolean {
  if (windowAccount !== undefined && (windowAccount?.accountId ?? null) === accountId) return false;
  resetWindowApps();
  service = null;
  windowAccount = accountId === null ? null : { accountId };
  return true;
}

/** Whose the pages' storage is, of the browser and of Apps: the account shown here, or the one this process runs for. */
export function pageStorageAccount(): string | null {
  return windowAccount === undefined ? process.env.GUGU_SERVER_ACCOUNT ?? null : windowAccount?.accountId ?? null;
}

function appUserData(): string {
  const data = app.getPath('userData');
  if (windowAccount === null) throw new Error('No account is showing Apps in this window');
  return windowAccount === undefined ? data : sessionDataDirFor(data, windowAccount.accountId);
}

export function appsRoot(): string {
  return dataPath(appUserData(), APP_INSTALL_DIRECTORY);
}

/**
 * 摩擦单 F81 (S23: `?? kanban-app/` in the person's repository) Where `app_create` writes an App's source when the
 * agent names no folder: this computer's own, outside every working copy — one folder per App id.
 */
const APP_SOURCES_DIR_NAME = 'app-sources';

export function appSourcesRoot(): string {
  return dataPath(appUserData(), APP_SOURCES_DIR_NAME);
}

/** #6387 The folder an extension's pages and its MCP programs share. */
export function appDataRoot(appId: string): string {
  return appDataDir(appUserData(), appId);
}

export function appsService(): AppsService {
  service ??= new AppsService(appsRoot(), appRefusals);
  return service;
}

/** Why the account may not use this App, installed here or not, for a reader outside the session host's bundle. */
export function appWithheldMessage(appId: string): string | undefined {
  return appsService().withheld(appId)?.message;
}
