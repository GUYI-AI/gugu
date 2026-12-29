import * as fs from 'node:fs';
import { app } from 'electron';
import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { readUserSettingsConfig, updateUserSettingsConfig } from '@gugu/core/cloud/userSettings';
import { dataPath } from '@gugu/core/local/state/localData';
import { REMOTE_WORKSPACE_CHUNK_BYTES, type AppBundleAction } from '@gugu/session-core/session-record/contract';
import { FOLDER_PACKAGE_MAX_BYTES } from '@shared/extensions/host-actions';
import { agreedTo, type AppCode } from '@shared/extensions/account-apps';
import { appKey, type AppIdentity } from '@shared/extensions/app-identity';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { log } from '@main/lib/logger';
import { remoteMachines } from '../session-extension-services';
import { accountAppsNotHere, followAccountApps, wantOn, type AccountApp, type AccountAppsMachine } from './account-apps-sync';
import { accountSettingsClient, currentAccountAccessToken } from './account-token';
import { applyInstalledApp } from './app-after-install';
import { packInstalledApp, unpackAppArchive } from './app-archive';
import { onAppWindow, refreshAppLists } from './app-window-link';
import { appsService } from './apps-root';
import { appsController } from './controller';
import { cloudAppMarket } from './market-catalog-root';
import { marketInstallRecord } from './release/market-release';

/** The account's record of the person's Apps on this computer, wired to the entrances their own clicks use. */

const SCOPE = 'apps';

function done(result: { success: boolean; error?: string }): void {
  if (!result.success) throw new Error(result.error);
}

async function install(appId: string, code: AppCode, thisDevice: string | null): Promise<void> {
  const service = appsService();
  if (code.origin === 'market') {
    const market = cloudAppMarket();
    const prepared = await market.materialize(appId, code.version, () => {});
    try {
      const installed = service.installFromDirectory(prepared.sourceDir, code.digest, 'market', undefined, undefined, marketInstallRecord(prepared));
      await applyInstalledApp(installed);
    } finally {
      market.discard(prepared);
    }
    return;
  }
  if (!code.device || code.device === thisDevice) throw new Error('no other computer is known to have this App');
  const bytes = await fetchPackage(code.device, appId, code.digest);
  const { dir } = await unpackAppArchive(service, bytes, dataPath(app.getPath('userData'), 'extension-attachments'));
  try {
    await applyInstalledApp(service.installFromDirectory(dir, code.digest, code.origin, code.publisher));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Asks the computer that has an App for its package, in the chunks a remote file save uses. */
async function fetchPackage(deviceId: string, appId: string, digest: string): Promise<Uint8Array> {
  const machines = (await remoteMachines())();
  const parts: Buffer[] = [];
  let offset = 0;
  let total = 1;
  while (offset < total) {
    const part = await machines.appBundle({ extensionId: appId, extensionName: appId }, deviceId, { action: 'app_bundle', digest, offset });
    const bytes = Buffer.from(part.data, 'base64');
    total = part.total;
    if (!bytes.length || total > FOLDER_PACKAGE_MAX_BYTES) throw new Error('the other computer did not send a usable App package');
    parts.push(bytes);
    offset += bytes.length;
  }
  return Buffer.concat(parts);
}

/** The package being sent, kept between the chunks of one asker. */
let packed: { key: string; bytes: Buffer } | null = null;

/** Another of the person's computers asks for an App installed here that it lacks. */
export async function answerAppBundle(appId: string, action: AppBundleAction): Promise<{ total: number; data: string }> {
  const service = appsService();
  if (service.get(appId).manifestDigest !== action.digest) {
    throw Object.assign(new Error(`${appId} here is not the version asked for`), { code: 'version-mismatch' });
  }
  const key = `${appId}@${action.digest}`;
  if (action.offset === 0 || packed?.key !== key) packed = { key, bytes: (await packInstalledApp(service, appId)).bytes };
  const { bytes } = packed;
  const data = bytes.subarray(action.offset, action.offset + REMOTE_WORKSPACE_CHUNK_BYTES).toString('base64');
  if (action.offset + REMOTE_WORKSPACE_CHUNK_BYTES >= bytes.length) packed = null;
  return { total: bytes.length, data };
}

function accountAppsMachine(): AccountAppsMachine {
  const thisDevice = async () => (await (await remoteMachines())().devices()).find((machine) => machine.thisMachine)?.deviceId ?? null;
  return {
    get service() {
      return appsService();
    },
    async account() {
      const token = await currentAccountAccessToken();
      const userId = token ? userIdFromSupabaseAccessToken(token) : null;
      if (!token || !userId) return null;
      const client = accountSettingsClient(token);
      return {
        userId,
        read: () => readUserSettingsConfig(client, userId, SCOPE),
        write: async (edit) => { await updateUserSettingsConfig(client, userId, SCOPE, edit); },
      };
    },
    deviceId: thisDevice,
    install: async (appId, code) => install(appId, code, await thisDevice()),
    uninstall: async (appId) => done(await appsController.uninstall({ extensionId: appId, keepData: true })),
    setEnabled: async (appId, enabled) => done(await appsController.setEnabled({ extensionId: appId, enabled })),
    setPermissionGranted: async (appId, permission, granted) =>
      done(await appsController.setPermissionGranted({ extensionId: appId, permission, granted })),
    setSettings: async (appId, settings) => done(await appsController.setSettings({ extensionId: appId, settings })),
    changed: (appId) => {
      refreshAppLists();
      void onAppWindow({ kind: 'permissions', appId }).catch((error: unknown) => log.warn('account apps: open pages were not told', { appId, error: String(error) }));
    },
    warn: (message, detail) => log.warn(`account apps: ${message}`, detail),
  };
}

let following: ReturnType<typeof followAccountApps> | null = null;
const follower = () => (following ??= followAccountApps(accountAppsMachine()));

/** Keeps this computer's Apps as the account has them; call it again when the account says its settings changed. */
export function accountAppsChanged(): Promise<void> {
  return follower().changed();
}

/** The account's Apps this computer does not have. */
export function accountOnlyApps(): Promise<AccountApp[]> {
  return accountAppsNotHere(accountAppsMachine());
}

/**
 * The person opens, or an agent of this computer asks for, an App of the account's that is not here: put in as the account
 * has it, with nothing asked (they agreed to it already). Throws why when it did not get here.
 */
export async function takeFromAccount(appId: string): Promise<void> {
  const machine = accountAppsMachine();
  const found = (await accountAppsNotHere(machine)).filter((each) => each.appId === appId);
  if (found.length !== 1) throw new Error(found.length ? `your account has two Apps called ${appId}` : `your account has no App called ${appId}`);
  const thisDevice = await machine.deviceId();
  if (!thisDevice) throw new Error('this computer is not registered to your account yet');
  await wantOn(machine, found[0]!.key, thisDevice);
  await accountAppsChanged();
  if (!appsService().isInstalled(appId)) throw new Error(follower().why(found[0]!.key) ?? 'it could not be installed');
}

/**
 * The person picked, in App `appId`, an agent or a computer: that computer gets the App too, set as here. A pick of this
 * computer asks for nothing.
 */
export async function wantAppOn(appId: string, deviceId: string): Promise<void> {
  const machine = accountAppsMachine();
  const identity = appsService().identityOf(appId);
  if (!identity || deviceId === await machine.deviceId()) return;
  // What is here reaches the account first: an App just installed may not be there yet.
  await accountAppsChanged();
  await wantOn(machine, appKey(identity), deviceId);
}

/** The person picked, in App `appId`, one of their agents or computers (`wantAppOn`). The pick never waits on it. */
export function appPicked(appId: string, picked: { agent: string } | { device: string }): void {
  void (async () => {
    const deviceId = 'device' in picked ? picked.device : await (await import('./app-files')).ownAgentDevice(picked.agent);
    if (deviceId) await wantAppOn(appId, deviceId);
  })().catch((error: unknown) => log.warn('account apps: the picked computer was not asked to install', { appId, error: String(error) }));
}

/**
 * What the person agreed to for this App on another of their computers, when it covers this install: the same source and
 * nothing more declared. Null asks them as ever.
 */
export async function agreedInAccount(identity: AppIdentity, manifest: ExtensionManifest, origin: AppCode['origin']): Promise<{ everyAgent: boolean } | null> {
  const found = (await accountAppsNotHere(accountAppsMachine())).find((each) => each.key === appKey(identity));
  if (!found || found.record.code.origin !== origin || !agreedTo(found.record.permissions, manifest.permissions)) return null;
  return { everyAgent: found.record.everyAgent };
}
