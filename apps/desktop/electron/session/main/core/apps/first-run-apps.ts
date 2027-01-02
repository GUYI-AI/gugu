import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isOfficialMarketSource } from '@shared/extensions/market';
import { app } from 'electron';
import { firstRunRunner, type FirstRunDeps, type FirstRunRecord } from '@shared/extensions/first-run';
import { log } from '@main/lib/logger';
import { appDataRoot, appsService } from './apps-root';
import { noteFirstRunProfile, readFirstRunRecord, writeFirstRunRecord } from './first-run-record';

/**
 * 首启默认组在这台电脑上(规矩在 @shared/extensions/first-run.ts):main 一起来就开始(embedded-boot.ts),❌ 等登录、
 * ❌ 等窗口 —— 市场索引和包都是下载站上的公开文件,装上写的也都是这台电脑自己的东西。咕咕 server 走同一个 boot,同样装上
 * (以前预装时 server 包里也带着它们;server 在一个账号连上来时才为它起宿主,所以是「账号连上就装」)。
 */

// Agents work web pages with `js` now; older market snapshots can still list Browser Use for first run.
const BROWSER_USE = 'browser-use';
const RETIRED = [BROWSER_USE];

// The old MCP made sessions/<id> even without saving anything. Uninstall removes the whole
// data folder, so leave anything beyond those empty directories for the person to review.
function hasBrowserOutput(root: string): boolean {
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) return true;
  return readdirSync(root, { withFileTypes: true }).some((entry) => {
    if (entry.name !== 'sessions' || !entry.isDirectory()) return true;
    const sessions = join(root, entry.name);
    return readdirSync(sessions, { withFileTypes: true }).some((session) =>
      !session.isDirectory() || readdirSync(join(sessions, session.name)).length > 0);
  });
}

/** Independent of first-run completion. The installed copy itself is the retry signal. */
export async function retireBrowserUse(): Promise<void> {
  const id = BROWSER_USE;
  if (!appsService().isInstalled(id)) return;
  const { appsController } = await import('./controller');
  // No await between checking the current copy and the controller taking it out of inventory.
  const service = appsService();
  if (!service.isInstalled(id) || service.origins()[id] !== 'market' || service.publishers()[id]) return;
  const source = service.marketSource(id);
  if (!source || !isOfficialMarketSource(source) || source.path !== 'sources/browser-use/app' || !/^[a-f0-9]{40}$/.test(source.commit)) return;
  if (service.hasLocalVariants(id)) return;
  if (hasBrowserOutput(appDataRoot(id))) {
    log.info('Keeping Browser Use with saved App data');
    return;
  }
  const result = await appsController.uninstall({ extensionId: id });
  if (!result.success) throw new Error(result.error);
  log.info('Uninstalled retired Browser Use');
}

/** A set noted before an App retired still names it; it never goes in now, so it leaves the set rather than keep it pending. */
export function withoutRetired(record: FirstRunRecord): FirstRunRecord {
  if (record.state !== 'pending' || !record.apps) return record;
  return { ...record, apps: record.apps.filter((id) => !RETIRED.includes(id)) };
}

function deviceDeps(): FirstRunDeps {
  const userData = app.getPath('userData');
  return {
    record: async () => withoutRetired(readFirstRunRecord(userData)),
    save: async (record) => writeFirstRunRecord(userData, record),
    offers: async () => {
      // Closed: none is marked, so the set is empty and this computer is done with it.
      const open = await (await import('./market-access')).firstRunOpen();
      return (await (await import('./market-catalog-root')).cloudAppMarket().offers()).map((entry) => ({
        manifest: entry.manifest,
        version: entry.version,
        firstRun: open && entry.firstRun && !RETIRED.includes(entry.manifest.id),
      }));
    },
    // An App whose files landed but whose record did not (the start ended in between) is not whole: put in again.
    here: async () => {
      const service = appsService();
      const origins = service.origins();
      return service
        .list()
        .extensions.map((entry) => entry.manifest.id)
        .filter((id) => origins[id] !== undefined);
    },
    usable: () => true,
    required: [],
    install: async (id, version) => {
      const { installAppFromMarket } = await import('./app-market-install');
      const outcome = await installAppFromMarket({ ref: { extensionId: id, version }, consent: { kind: 'gugu' } });
      if (!outcome.installed) throw new Error(`${id}@${version} did not go in (${outcome.outcome})`);
      log.info('first-run: in', { id, version });
    },
    arriving: () => {},
    now: () => new Date().toISOString(),
    warn: (message, detail) => log.warn(`first-run: ${message}`, detail),
  };
}

let runner: ReturnType<typeof firstRunRunner> | null = null;

/** A go at the first-run set: at the start of every start, and again when a file of an App still on its way is opened. */
export function runFirstRunApps(): Promise<void> {
  runner ??= firstRunRunner(deviceDeps());
  return runner.run();
}

/**
 * First-run at boot, for the hosts it belongs to: the desktop and 咕咕 server — both boot with `browserFeatures`. The web build's
 * headless host (session-host-entry.ts) reads the desktop's own profile (electron-shim's desktop-pointer), so first-run there
 * is the desktop's: it neither notes the profile nor starts a go (复评 10-16: it used to start one, on the desktop's record).
 */
export function firstRunAtBoot(
  browserFeatures: boolean,
  steps: { note: (userData: string) => unknown; start: () => Promise<void> } = {
    note: noteFirstRunProfile,
    start: () => {
      void retireBrowserUse().catch((error: unknown) => log.warn('Could not retire Browser Use', { error: String(error) }));
      return runFirstRunApps();
    },
  }
) {
  return {
    /** The very first thing in a boot, before anything makes the Apps' folder: whether this profile is a new one. */
    noteProfile(userData: string): void {
      if (!browserFeatures) return;
      try {
        steps.note(userData);
      } catch (error) {
        log.warn('first-run: could not note whether this profile is new; no first-run Apps this start', { error: String(error) });
      }
    },
    /** Once this start's Apps are up: the set's go, in the background (the boot does not wait for it). */
    start(): void {
      if (!browserFeatures) return;
      void steps.start().catch((error: unknown) => log.warn('first-run: could not start', { error: String(error) }));
    },
  };
}
