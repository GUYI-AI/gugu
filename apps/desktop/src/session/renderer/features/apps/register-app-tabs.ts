import { log } from '@renderer/utils/logger';
import { rpc } from '@renderer/lib/ipc';
import { platform } from '@/platform';
import { UI_EVENTS } from '@/lib/uiEvents';
import { sessionTabRegistry } from '@renderer/features/sessions/session-tab-registry';
import { createAppTabProvider } from './app-tab-provider';
import { installedApps, marketUpdates, peekInstalledApps, LOCAL_HOST, type InstalledApps } from './installed-apps';
import { extensionTabKind, type ExtensionManifest } from '@shared/extensions/manifest';

// The tab providers follow what is installed here (a flow diffing each value with the one before). Refs #2374.
let followed: Map<string, { manifest: ExtensionManifest; enabled: boolean }> | null = null;

function follow(apps: InstalledApps | null): void {
  if (!apps) return;
  const before = followed;
  followed = new Map(apps.manifests.map((manifest) => [manifest.id, { manifest, enabled: apps.isEnabled(manifest.id) }]));
  for (const manifest of apps.manifests) {
    const enabled = apps.isEnabled(manifest.id);
    // Switched-off extensions stay listed but are not offered: no provider, so their tabs hold as the placeholder (#5265).
    if (enabled) registerAppTabs(manifest);
    else if (before?.get(manifest.id)?.enabled) {
      unregisterAppTabs(manifest.id, manifest.contributes.tabs.map((tab) => tab.name), { closeOpenTabs: true });
    }
  }
  for (const [id, { manifest }] of before ?? []) {
    if (followed.has(id)) continue;
    unregisterAppTabs(id, manifest.contributes.tabs.map((tab) => tab.name));
  }
}

let following = false;

function ensureFollowing(): void {
  if (following) return;
  following = true;
  installedApps.subscribe([LOCAL_HOST], () => follow(peekInstalledApps(LOCAL_HOST)));
  follow(peekInstalledApps(LOCAL_HOST));
}

export function wireInstalledAppTabs(): void {
  // Only this computer's main process is asked: a phone's App store hears the edition itself.
  if (platform.kind === 'electron') window.addEventListener(UI_EVENTS.accountAppsChanged, () => {
    void rpc.extensions.refreshAppPolicy().catch((error: unknown) => log.warn('The account\'s App list was not asked again:', error));
  });
  void registerInstalledAppTabs().catch((error: unknown) => log.warn('Installed extensions could not be read:', error));
}

/** Reads what is installed here again, now; the tab providers follow it. */
export async function registerInstalledAppTabs(): Promise<void> {
  ensureFollowing();
  await installedApps.reread(LOCAL_HOST);
}

/**
 * What is installed here changed (here, or #6264 from another desktop). What the market has to say is about what is
 * installed: an App updated by itself (auto-update-apps.ts) has no update now.
 */
export async function resyncInstalledAppTabs(): Promise<void> {
  await registerInstalledAppTabs();
  void marketUpdates.refresh(LOCAL_HOST);
}

/** Registers every tab one extension contributes — on install, and on switching it back on. */
function registerAppTabs(manifest: ExtensionManifest): void {
  for (const contribution of manifest.contributes.tabs) {
    registerAppTabProvider(manifest.id, contribution.name);
  }
}

/**
 * Withdraws the tab providers an extension contributed, after it is uninstalled.
 *
 * Open tabs are not closed — the user did not close them — but they fall back to the
 *「未加载」placeholder, and the uninstalled extension's surface is torn down with the
 * resource. Leaving it registered would let a just-removed extension keep drawing
 * (and keep its webview alive) until the next restart, which is precisely the state a
 * user who uninstalls something they stopped trusting is trying to leave.
 *
 * Reinstalling re-registers the same kinds, and PaneStore promotes those very tabs
 * back in place. Refs #2374.
 */
function unregisterAppTabs(
  appId: string,
  tabNames: readonly string[],
  options: {
    /**
     * Close the tabs first instead of leaving placeholders. For a disable the
     * user asked for from the panel: "stop showing it" must not leave litter
     * behind (owner, #5265). Uninstall keeps the placeholder rule above.
     */
    closeOpenTabs?: boolean;
  } = {}
): void {
  for (const tabName of tabNames) {
    const kind = extensionTabKind(appId, tabName);
    if (options.closeOpenTabs) sessionTabRegistry.closeKind(kind);
    sessionTabRegistry.unregister(kind);
  }
}

/** Tolerates a kind already registered: a reinstall keeps the live provider and its open tabs. */
function registerAppTabProvider(appId: string, tabName: string): void {
  const provider = createAppTabProvider(appId, tabName);
  if (sessionTabRegistry.has(provider.kind)) return;
  try {
    sessionTabRegistry.register(provider);
  } catch (error) {
    log.warn(`Failed to register extension tab provider ${provider.kind}:`, error);
  }
}
