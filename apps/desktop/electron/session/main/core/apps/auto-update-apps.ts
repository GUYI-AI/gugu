import { autoUpdatesFrom } from '@shared/extensions/market-entries';
import { appsAutoUpdatedChannel, type AppsAutoUpdated } from '@shared/extensions/marketEvents';
import { events, log } from '../session-extension-services';
import { appPageOpen } from './app-window-link';
import { appsService } from './apps-root';
import { installAppFromMarket, type MarketInstallDependencies } from './app-market-install';
import { installPlan } from './install-plan';
import type { CloudAppMarket } from './market-catalog';

/**
 * Market Apps update by themselves (owner 10-19「app 版本管理 参考 vscode extension 版本管理」「1 可以」), as VS Code's
 * extensions do (`extensions.autoUpdate` defaults to on). Which ones: installed from the market, switched on, their
 * 「自动更新」 not off (VS Code `shouldAutoUpdateExtension`: pinned, excluded and disabled ones are skipped,
 * https://github.com/microsoft/vscode/blob/af18ca5130bd7164867b2784b3aba68b4de38116/src/vs/workbench/contrib/extensions/browser/extensionsWorkbenchService.ts#L2337-L2372 ).
 * A version that would ask the person (it declares more) is not put in by itself — it waits for their 「更新」, as VS Code
 * leaves an update needing consent (#L2269-L2312). The update is the one 「更新」 runs (`installExtensionFromMarket`), its
 * yes the press it would be (`return`, then `given` on these bytes): no second way to land an App.
 *
 * When: whenever the market's index comes in changed — opening the 「App」 page, an install, once a start, and any read of
 * an index older than its max-age (market-snapshot.ts), an agent using an App's program among them — no timer (product
 * spec: ❌ 轮询). An App with a page open is not changed under it
 * (owner 11-30): it waits for its last page to close (`pageClosed`), so the next open is the new version. A program call
 * under way is not cut either: the upgrade retires the old program once its last call is answered (app-programs.ts
 * `retireAppPrograms`), and the next call starts the new one.
 * What a pass did, and what waits for the person, goes to the window as one notice each (`appsAutoUpdatedChannel`).
 */

interface AutoUpdateDependencies extends MarketInstallDependencies {
  market?: Pick<CloudAppMarket, 'updatesFor' | 'entry' | 'materialize' | 'hold' | 'held' | 'discard'>;
  /** Whether the App has a page open now (extension-bridge's bindings). */
  hasOpenPage?: (appId: string) => boolean;
}

/** Apps whose update waits for their last page to close. */
const waitingForClose = new Set<string>();

/** One pass: what is updated here now. Each App on its own — one that fails is logged and the rest go on. */
export async function autoUpdateAppsOnce(dependencies: AutoUpdateDependencies = {}): Promise<AppsAutoUpdated> {
  const hasOpenPage = dependencies.hasOpenPage ?? ((id: string) =>
    appPageOpen(id, pageClosed, (error) => log.warn('auto-update: lost the page close notification', { id, error })));
  const market = dependencies.market ?? (await import('./market-catalog-root')).cloudAppMarket();
  const service = appsService();
  const origins = service.origins();
  const off = new Set(service.autoUpdateOffIds());
  const { extensions: apps, invalid } = service.list();
  // An App written for an older interface does not run here, and goes to the version the market has for this one (App 模型 v2).
  const eligible = [
    ...apps.map(({ manifest }) => ({ id: manifest.id, version: manifest.version })),
    ...invalid.flatMap(({ dirName }) => service.olderInterface(dirName) ?? []).map(({ id, version }) => ({ id, version })),
  ].filter(({ id }) => origins[id] === 'market' && service.isEnabled(id) && !off.has(id));
  const pass: AppsAutoUpdated = { updated: [], asks: [] };
  if (eligible.length === 0) return pass;
  for (const update of autoUpdatesFrom(await market.updatesFor(eligible), eligible)) {
    const ref = { extensionId: update.id, version: update.version };
    try {
      // Read off the index's copy of its manifest first: one that would ask is not downloaded for nothing at every start.
      const offered = await market.entry(update.id);
      if (offered?.version === update.version && installPlan(service, offered.manifest, 'market').asks) {
        log.info('auto-update: waits for the person (it asks for more)', update);
        pass.asks.push(update);
        continue;
      }
      // Subscribe before asking: the last page can close while the answer is in flight.
      waitingForClose.add(update.id);
      if (await hasOpenPage(update.id)) {
        log.info('auto-update: waits for its page to close', update);
        continue;
      }
      waitingForClose.delete(update.id);
      const handed = await installAppFromMarket({ ref, consent: { kind: 'return' } }, { ...dependencies, market });
      if (handed.outcome !== 'ask') throw new Error(`the market install answered ${handed.outcome}`);
      if (handed.asks) {
        log.info('auto-update: waits for the person (it asks for more)', update);
        pass.asks.push(update);
        continue;
      }
      const done = await installAppFromMarket({ ref, consent: { kind: 'given', digest: handed.ask.manifestDigest } }, { ...dependencies, market });
      if (!done.installed) throw new Error(`the market install answered ${done.outcome}`);
      log.info('auto-update: updated', update);
      pass.updated.push(update);
    } catch (error) {
      waitingForClose.delete(update.id);
      log.warn('auto-update: not updated', { ...update, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return pass;
}

/** An App's last page went away (extension-bridge `onLastPageClosed`): an update waiting for that goes in now. */
export function pageClosed(appId: string): void {
  if (waitingForClose.has(appId)) void autoUpdateApps();
}

let running: Promise<void> | null = null;
let again = false;

/** A pass, never two at once: asked while one runs, one more runs after it (the index or a switch changed meanwhile). */
export function autoUpdateApps(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      const pass = await autoUpdateAppsOnce().catch((error: unknown) => {
        log.warn('auto-update: the pass stopped', { error: String(error) });
        return null;
      });
      if (pass && (pass.updated.length > 0 || pass.asks.length > 0)) events.emit(appsAutoUpdatedChannel, pass);
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

/**
 * At boot, for the hosts that keep Apps — the desktop and 咕咕 server (`browserFeatures`, as first-run): the index is asked
 * for once, and every time it comes in changed a pass follows. 咕咕 server has no window to ask the index for, and its Apps
 * are agents' tools nobody presses 「更新」 for: an agent using one is its read of the market (`onAppProgramUse`).
 */
export function autoUpdateAtBoot(browserFeatures: boolean): void {
  if (!browserFeatures) return;
  void (async () => {
    const market = (await import('./market-catalog-root')).cloudAppMarket();
    (await import('./app-bridge')).onLastPageClosed(pageClosed);
    (await import('./app-programs')).onAppProgramUse(() => market.freshen());
    market.onRefreshed((refreshed) => {
      if (refreshed.outcome === 'changed') void autoUpdateApps();
    });
    await market.refresh();
    await autoUpdateApps();
  })().catch((error: unknown) => log.warn('auto-update: could not start', { error: String(error) }));
}
