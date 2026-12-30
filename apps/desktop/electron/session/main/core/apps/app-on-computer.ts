import * as fs from 'node:fs';
import { app } from 'electron';
import { dataPath } from '@gugu/core/local/state/localData';
import { REMOTE_WORKSPACE_CHUNK_BYTES, type AppBundleAction, type AppBundlePart, type AppPutAction, type RemoteAppCaller } from '@gugu/session-core/session-record/contract';
import { appKey } from '@shared/extensions/app-identity';
import { hereGives } from '@shared/extensions/app-places';
import { FOLDER_PACKAGE_MAX_BYTES } from '@shared/extensions/host-actions';
import { appDeviceId } from '@shared/extensions/machine-call';
import { compareExtensionVersions } from '@shared/extensions/manifest';
import { remoteMachines } from '../session-extension-services';
import { applyInstalledApp } from './app-after-install';
import { packInstalledApp, unpackAppArchive } from './app-archive';
import { appsService } from './apps-root';
import { cloudAppMarket } from './market-catalog-root';
import { marketInstallRecord } from './release/market-release';

/**
 * `gugu.installOn` (API 91): an App puts itself on another of the person's computers, with what they allowed it here, and
 * nothing is asked. When is the App's to say (the person picking an agent there, say); gugu does none of it by itself.
 */
export async function installOn(appId: string, target: { agent?: unknown; device?: unknown }): Promise<{ installed: boolean }> {
  const { agent, device } = target;
  if ((typeof agent === 'string') === (typeof device === 'string')) throw refused('invalid', 'installOn takes { agent } or { device }');
  const deviceId = typeof device === 'string' ? appDeviceId(device) : await (await import('./app-files')).ownAgentDevice(agent as string);
  if (!deviceId) throw refused('not-found', 'That is not an agent of theirs on one of their computers');
  const machines = (await remoteMachines())();
  if (await machines.isThisDevice(deviceId)) return { installed: false };
  const service = appsService();
  const identity = service.identityOf(appId);
  if (!identity) throw refused('denied', 'This App has no verified publisher, so another computer cannot tell it is the same: install it again');
  // A fork that is switched on stays on its computer.
  if (service.variants(appId).active !== 'upstream') throw refused('denied', 'A fork stays on its own computer');
  const { manifest, manifestDigest } = service.get(appId);
  const publisher = service.publishers()[appId];
  return await machines.appPut({ extensionId: appId, extensionName: manifest.name }, deviceId, {
    action: 'app_put',
    origin: service.origins()[appId]!,
    version: manifest.version,
    digest: manifestDigest,
    key: appKey(identity),
    ...(publisher ? { publisher } : {}),
    revoked: service.revokedPermissions(appId),
    every_agent: hereGives(service.givenHere(identity)),
  }) as { installed: boolean };
}

const refused = (code: 'invalid' | 'not-found' | 'denied', message: string) => Object.assign(new Error(message), { code });

/** Installs under way here, so that two picks in a row make one. */
const putting = new Map<string, Promise<{ installed: boolean }>>();

/** Another of the person's computers puts its App here (`installOn` there). */
export function answerAppPut(caller: RemoteAppCaller, action: AppPutAction): Promise<{ installed: boolean }> {
  const appId = caller.extensionId;
  const running = putting.get(appId);
  if (running) return running;
  const put = install(appId, caller.deviceId, action).finally(() => putting.delete(appId));
  putting.set(appId, put);
  return put;
}

async function install(appId: string, from: string, action: AppPutAction): Promise<{ installed: boolean }> {
  const service = appsService();
  const had = service.isInstalled(appId);
  if (had) {
    const here = service.identityOf(appId);
    // Another publisher's App holds the id here: replacing it is the person's to ask.
    if (!here || appKey(here) !== action.key) throw new Error(`another App called ${appId} is installed here`);
    const { manifest, manifestDigest } = service.get(appId);
    // The same, or newer: left as it is, with what was allowed here.
    if (manifestDigest === action.digest || compareExtensionVersions(manifest.version, action.version) > 0) return { installed: false };
  }
  await land(appId, from, action);
  return { installed: true };
}

/** Installs the bytes the person agreed to, from the market or from the computer that has them. */
async function land(appId: string, from: string, { origin, version, digest, publisher, revoked, every_agent }: AppPutAction) {
  const service = appsService();
  const carried = { revoked, everyAgent: every_agent };
  if (origin === 'market') {
    const market = cloudAppMarket();
    const prepared = await market.materialize(appId, version, () => {});
    try {
      await installAndActivate(appId, () => service.installFromDirectory(prepared.sourceDir, digest, 'market', undefined, undefined, marketInstallRecord(prepared), carried));
    } finally {
      market.discard(prepared);
    }
    return;
  }
  const { dir } = await unpackAppArchive(service, await fetchPackage(from, appId, digest), dataPath(app.getPath('userData'), 'extension-attachments'));
  try {
    await installAndActivate(appId, () => service.installFromDirectory(dir, digest, origin, publisher, undefined, undefined, carried));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Activates what is on disk however far the install got, so nothing already open keeps what was just taken back. */
async function installAndActivate(appId: string, install: () => unknown): Promise<void> {
  try {
    install();
  } finally {
    if (appsService().isInstalled(appId)) await applyInstalledApp({ manifest: { id: appId } });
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

/** The computer an App was put on asks this one for its package. */
export async function answerAppBundle(appId: string, action: AppBundleAction): Promise<AppBundlePart> {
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
