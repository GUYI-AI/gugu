import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { requireAgentFileTreeAccess } from '@gugu/core/local/state/agentFileBoundary';
import { dataPath } from '@gugu/core/local/state/localData';
import { edition } from '@gugu/edition/main';
import { attachmentInstallPlan, attachmentSheetSource } from '@shared/extensions/attachment-install';
import { INSTRUCTIONS_MAX_CHARS } from '@shared/extensions/app-listing';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import { appIdentityOf } from '@shared/extensions/app-identity';
import { currentAccountAccessToken } from '../session-extension-services';
import { appsService } from './apps-root';
import { packBundleCopy, packInstalledApp, unpackAppArchive } from './app-archive';
import { installPrepared } from './install-prepared';

/** `skill`: the folder of one skill in this computer's library, wrapped as an App of its own for the shelf. */
export type ShelfSource = { app: string; version: string; installed: boolean; skill?: string };
/** `asked`: the person asked for it and was let have it, so it installs by itself though it is not for everyone. */
export type ShelfSelection = { listing: string; automatic: boolean; asked?: boolean };

export async function copyForShelf(source: ShelfSource) {
  if (!/^[a-z0-9][a-z0-9.-]{0,127}$/.test(source.app) || typeof source.version !== 'string' || typeof source.installed !== 'boolean') {
    throw new Error('Invalid App selection');
  }
  const service = appsService();
  async function copyOffer() {
    const market = (await import('./market-catalog-root')).cloudAppMarket();
    const prepared = await market.materialize(source.app, source.version);
    try {
      return await packBundleCopy(service, prepared.sourceDir, source.app);
    } finally {
      market.discard(prepared);
    }
  }
  const { manifest, bytes } = source.skill !== undefined ? await packSkill(service, source, source.skill)
    : source.installed ? await packInstalledApp(service, source.app) : await copyOffer();
  if (manifest.id !== source.app || manifest.version !== source.version) throw new Error('App version changed');
  if (bytes.length > 16 * 1024 * 1024) throw new Error('App exceeds shelf package size');
  return bytes.toString('base64');
}

/** A skill folder has no manifest: it goes out as an App that gives agents this one skill and has no page of its own. */
async function packSkill(service: ReturnType<typeof appsService>, source: ShelfSource, dir: string) {
  const { skillLibraryService } = await import('../skill-library/service');
  const skill = (await skillLibraryService.list()).find(row => row.dir === dir);
  if (!skill) throw new Error('This skill is no longer on this computer');
  const staging = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'gugu-shelf-skill-'));
  try {
    const folder = path.join(staging, 'skills', path.basename(skill.dir));
    await requireAgentFileTreeAccess(skill.dir);
    await fs.promises.cp(skill.dir, folder, { recursive: true, dereference: false, verbatimSymlinks: true });
    const line = `Read the ${skill.name} skill when a task matches it: ${skill.description}`.replace(/\s+/g, ' ');
    await fs.promises.writeFile(path.join(staging, 'manifest.json'), JSON.stringify({
      id: source.app, name: skill.name.slice(0, 64), version: source.version, apiVersion: EXTENSION_API_VERSION, defaultLocale: 'zh-CN',
      permissions: { capabilities: ['agents:tools'] },
      contributes: { skills: 'skills', instructions: line.slice(0, INSTRUCTIONS_MAX_CHARS).trim() },
    }));
    return await packBundleCopy(service, staging, source.app);
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }
}

function checkShelfSelection(listing: string) {
  const read = edition.readShelfPackage;
  if (!read || !/^[0-9a-f-]{36}$/.test(listing)) throw new Error('Shelf unavailable');
  return read;
}

function existingShelfInstall(service: ReturnType<typeof appsService>, id: string) {
  const row = service.list().extensions.find(item => item.manifest.id === id);
  if (!row) return undefined;
  return { manifest: row.manifest, manifestDigest: row.manifestDigest, origin: service.origins()[id],
    publisher: service.publishers()[id] ?? null, revokedPermissions: service.revokedPermissions(id) };
}

function checkShelfManifest(item: { digest: string; app: string; version: string }, sha256: string, manifest: { id: string; version: string }) {
  if (sha256 !== item.digest || manifest.id !== item.app || manifest.version !== item.version) throw new Error('Shelf package changed');
}

// Only the host may identify the signed-in publisher and fetch the archive. A shelf copy has no market update source.
export async function installShelfApp({ listing, automatic, asked = false }: ShelfSelection) {
  const read = checkShelfSelection(listing);
  async function load() {
    const token = await currentAccountAccessToken();
    if (!token) throw new Error('Sign in to install');
    return read(token, listing);
  }
  const item = await load();
  const service = appsService();
  const current = () => service.list().extensions.find(row => row.manifest.id === item.app);
  const wanted = (row: { preinstall: boolean }) => row.preinstall || asked;
  if (automatic && (!wanted(item) || current())) return 'skipped';
  if (item.archive.length > 22369624) throw new Error('Invalid package size');
  const { dir, sha256 } = await unpackAppArchive(service, Buffer.from(item.archive, 'base64'), dataPath(app.getPath('userData'), 'extension-attachments'));
  try {
    const { manifest, manifestDigest } = service.inspectDirectory(dir);
    checkShelfManifest(item, sha256, manifest);
    const installed = existingShelfInstall(service, item.app);
    const publisher = { id: 'shelf-' + item.team, name: item.name };
    const plan = attachmentInstallPlan({ candidate: manifest, publisher: publisher.id, installed, unasked: false });
    if (plan.kind === 'refuse' || plan.kind === 'held' || (automatic && installed)) return 'held';
    if (automatic && plan.kind === 'ask') return 'permission';
    const result = await installPrepared({
      dir, manifest, manifestDigest, origin: 'attachment', publisher, asks: plan.kind === 'ask',
      sheet: {
        installed: plan.kind === 'ask' ? plan.installed : installed?.manifest,
        revokedPermissions: [...(plan.kind === 'ask' ? plan.revokedPermissions : installed?.revokedPermissions ?? [])],
        attachment: attachmentSheetSource(publisher.name, plan),
      },
      places: { identity: appIdentityOf({ manifest, publisher, origin: 'attachment' }) },
      beforeInstall: async () => {
        // A sheet may have stayed open while the listing, account, audience or installed version changed.
        const now = await load();
        if (now.digest !== item.digest || now.team !== item.team || current()?.manifestDigest !== installed?.manifestDigest ||
            (automatic && (!wanted(now) || current()))) throw new Error('Shelf or installation changed');
      },
    }, { kind: 'here' }, automatic ? { requestInstallConsent: async () => ({ outcome: 'declined' }) } : {});
    return automatic && result.outcome === 'declined' ? 'permission' : result.outcome;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}
