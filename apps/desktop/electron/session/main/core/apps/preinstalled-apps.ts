import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { appsService } from '@main/core/apps/apps-root';
import type { AppsService } from '@main/core/apps/apps-service';
import { log } from '@main/lib/logger';

/**
 * Apps that ship inside gugu — the workspace first (真源 §2.6: 工作区是一个预装 App). They are
 * ordinary Apps written against the public API only; what makes them preinstalled is where they
 * come from and who installs them:
 *
 * - **Where**: `apps/desktop/preinstalled-apps/<id>/` in the repo, `Resources/preinstalled-apps/` in a
 *   package (electron-builder.cjs). A gugu server is the desktop without a window and gets every one of
 *   them: its package carries the folder at `app/apps/desktop/preinstalled-apps/` (build-gugu-server.mjs),
 *   which is where the unpackaged path resolves there. `GUGU_PREINSTALLED_APPS_DIR` overrides all for tests.
 * - **Who**: gugu, at the start (embedded-boot.ts), with origin `preinstalled` — the bytes installed
 *   are the bytes this build shipped, so an update of gugu is an update of its Apps. One installed from the same
 *   content is left alone without reading it (`shippedMark`); a dev server and a test's folder have no such content
 *   known, so there a folder edited shows up on the next start. No consent dialog: what a preinstalled App may
 *   do was reviewed with gugu itself.
 * - **Never removed**: uninstall and switch-off refuse (apps-service.ts), and no other
 *   package may take its id.
 * - **Until gugu stops shipping it**: one installed as preinstalled that this build no longer carries is left where it is
 *   and becomes the person's, an ordinary market App (`releasePreinstalled`) — it can then be switched off, uninstalled
 *   and updated from the market. Which ones is read from the record, never named here.
 */
const PREINSTALLED_APPS_RESOURCE_DIR = 'preinstalled-apps';

/** What each App this build ships is, by content (scripts/build/preinstalled-app-digests.mts). */
declare const __GUGU_PREINSTALLED_APPS__: Record<string, string> | undefined;
function shippedContents(): Record<string, string> {
  if (typeof __GUGU_PREINSTALLED_APPS__ === 'undefined' || process.env.GUGU_PREINSTALLED_APPS_DIR || process.env.VITE_DEV_SERVER_URL) return {};
  return __GUGU_PREINSTALLED_APPS__;
}

/** In an installed App's folder, the shipped content it came from. Kept there, so files anyone puts in its place have none. */
const shippedMark = (rootDir: string) => path.join(rootDir, '.gugu-shipped');

function installedFrom(service: Pick<AppsService, 'get' | 'origins'>, id: string, content: string): boolean {
  if (service.origins()[id] !== 'preinstalled') return false;
  try { return fs.readFileSync(shippedMark(service.get(id).rootDir), 'utf8') === content; }
  catch { return false; } // Not there, or not whole: installed again.
}

function preinstalledAppsRoot(): string {
  const override = process.env.GUGU_PREINSTALLED_APPS_DIR;
  if (override) return override;
  return app.isPackaged
    ? path.join(process.resourcesPath, PREINSTALLED_APPS_RESOURCE_DIR)
    : path.join(app.getAppPath(), 'apps', 'desktop', PREINSTALLED_APPS_RESOURCE_DIR);
}

interface PreinstalledAppsReport {
  installed: string[];
  /** Directories that did not install; why is in the log (the error text is for whoever debugs it). */
  failed: string[];
  /** The folder looked in, when it is not there: this build shipped no Apps. */
  missing: string | null;
  /** Installed as preinstalled by an earlier build, not shipped by this one: now the person's market Apps. */
  released: string[];
}

/**
 * Installs every preinstalled App from `root` that is not installed from the same content (`contents`), replacing whatever
 * copy is there, and makes sure it is on; then releases each one recorded as preinstalled that `root` no longer carries. One App failing is
 * reported and does not stop the others.
 */
export function ensurePreinstalledApps(
  service: Pick<AppsService, 'get' | 'inspectDirectory' | 'installFromDirectory' | 'isEnabled' | 'setEnabled' | 'origins' | 'releasePreinstalled'> = appsService(),
  root: string = preinstalledAppsRoot(),
  contents: Record<string, string> = shippedContents(),
): PreinstalledAppsReport {
  const report: PreinstalledAppsReport = { installed: [], failed: [], missing: null, released: [] };
  if (!fs.existsSync(root)) {
    // A build without the folder is a broken build, not one that stopped shipping its Apps: nothing is released.
    log.error('extensions: the preinstalled Apps folder is missing, so none are installed', { root });
    return { ...report, missing: root };
  }
  // What this build carries, by id — a folder that does not install this time still counts by its name: it is shipped.
  const shipped = new Set<string>();
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(root, entry.name);
    shipped.add(entry.name);
    try {
      const content = contents[entry.name];
      if (content && installedFrom(service, entry.name, content)) continue;
      const { manifest, manifestDigest } = service.inspectDirectory(dir);
      shipped.add(manifest.id);
      const { rootDir } = service.installFromDirectory(dir, manifestDigest, 'preinstalled');
      if (content) fs.writeFileSync(shippedMark(rootDir), content);
      if (!service.isEnabled(manifest.id)) service.setEnabled(manifest.id, true);
      report.installed.push(manifest.id);
    } catch (error) {
      report.failed.push(entry.name);
      log.error('extensions: a preinstalled App could not be installed', { dir: entry.name, error });
    }
  }
  for (const [id, origin] of Object.entries(service.origins())) {
    if (origin !== 'preinstalled' || shipped.has(id)) continue;
    try {
      service.releasePreinstalled(id);
      report.released.push(id);
      log.info('extensions: a preinstalled App this build no longer ships is now a market App', { id });
    } catch (error) {
      report.failed.push(id);
      log.error('extensions: a preinstalled App this build no longer ships could not be released', { id, error });
    }
  }
  return report;
}
