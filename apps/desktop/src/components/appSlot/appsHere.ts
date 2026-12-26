import { edition } from '@gugu/edition/renderer'
import { revealSessionpage } from '../../hooks/useSessionpageReveal'
import type { ErrorDetail } from '../../session/shared/extensions/bridge-protocol'
import { rendererLogger } from '../../lib/log'
import { UI_EVENTS } from '../../lib/uiEvents'
import { platform } from '../../platform'
import { onMachineEvent, rpc } from '../../session/renderer/lib/ipc'
import { marketRefreshedChannel } from '../../session/shared/extensions/marketEvents'
import { appState } from '../../session/renderer/lib/stores/app-state'
import type { AppInChat, AppOpenWithDetail } from '../../session/shared/extensions/app-runtime-protocol'
import type { AppInstallConsentOutcome } from '../../session/shared/extensions/host-actions'
import type { InstallConsentAsk } from '../../session/renderer/features/apps/install-consent'
import type { ExtensionManifest } from '../../session/shared/extensions/manifest'
import { appInChat, groupFileOpener, phoneRuns } from './phoneAppHost'
import { grantableBy, type AttachmentInstallRefused, type AttachmentPackage } from '../../session/shared/extensions/attachment-install'
import { PHONE_CAPABILITIES, phoneApps } from './phoneApps'
import { phoneMarketCatalog } from '../settings/phoneMarketPage'
import { setAppEnabled } from '../../session/renderer/features/apps/set-app-enabled'
import { PHONE_HOST } from '../../session/renderer/features/apps/installed-apps'
import type { HandedConsent } from '../../session/shared/extensions/install-consent-flow'

const log = rendererLogger('app-slot/apps-here')

/** An answer as main's RPC gives it (the phone's are the same shape): `data` when it succeeded, `error` when not. */
type Answer<T> = { success: boolean; data?: T; error?: string; detail?: ErrorDetail }

/** An install from a card, as either side answers it (`installAttachment`). */
type AppInstallAnswer =
  /** E-05: what is here did not come from a chat — said to the person (`refusedLine`). */
  | AttachmentInstallRefused
  | { installed: boolean; outcome: string; id: string; name: string; version: string; updatedFrom?: string }
  /** Nobody clicked, and its publisher published nothing here (摩擦单 F66): not even downloaded. */
  | { installed: false; outcome: 'held' }

/** An install from the market, as either side answers it (main's installExtensionFromMarket, the phone's own). */
type AppMarketAnswer =
  | { installed: true; outcome: 'confirmed'; id: string; name: string; version: string; updatedFrom?: string }
  /** `consent: return`: what it would ask, handed back (`asks` false: nothing to agree to — installed at once with `given`). */
  | { installed: false; outcome: 'ask'; id: string; name: string; version: string; ask: InstallConsentAsk; asks: boolean }
  | { installed: false; outcome: Exclude<AppInstallConsentOutcome, 'confirmed'>; id: string; name: string; version: string }

/** Which market App to install, and who asks the person (installExtensionFromMarket's `consent`). */
interface AppMarketInstall {
  ref: { extensionId: string; version?: string }
  chatId?: string
  consent?: HandedConsent
}

/**
 * This device's Apps (L9): who installs them from a chat, who says which App opens a group file, where 「始终用它」 is
 * kept — main on the desktop (`rpc.extensions`), the phone's own App store in this page (phoneApps.ts). The card and the
 * group's panel ask here, never which platform they are on; what is installed they read from the `installedExtensions`
 * replica under `HERE_HOST`, which both fill. None on the web, where Apps do not run.
 */
interface AppsHere {
  /** Whether this device can use the App at all — by what it can do (app-redesign §5): the desktop every App, the phone `phoneRuns`. */
  runs(manifest: ExtensionManifest): boolean
  /**
   * The App as this device can grant it (`grantableBy`, 125 10-06): what its consent asks, and what its card says it asks
   * for — the desktop the whole of it, the phone only what a phone has.
   */
  grantable(manifest: ExtensionManifest): ExtensionManifest
  installAttachment(args: AttachmentPackage & { unasked?: boolean; chatId?: string }): Promise<Answer<AppInstallAnswer>>
  /** An App from the market, installed the one way (161 10-15): main on the desktop, the phone's own store on the phone. */
  installFromMarket(args: AppMarketInstall): Promise<Answer<AppMarketAnswer>>
  /** The market's Apps this device can install, each its version for here: what a group's 「用 X 打开」 offer looks among. */
  marketOffers(): Promise<Answer<{ manifest: ExtensionManifest; version: string }[]>>
  /** The Apps a list picks among: on a computer, the market's for it; on the phone, every one the market has for a computer. */
  catalog(): Promise<Answer<{ manifest: ExtensionManifest; iconUrl: string | null }[]>>
  /** The market index this device reads was fetched again and differs (`changed`): what it offers is read again. Returns stop. */
  onMarketChanged(listener: () => void): () => void
  /** `at`: the place a pill points at — the App that opens the file gets it as a `link` event (desktop: main; phone: its host). */
  groupFileOpener(args: { chatId?: string; itemId: string; at?: Record<string, string>; among?: string[] }): Promise<Answer<AppOpenWithDetail>>
  /** An App picked in a chat, not as a page of its own: the file it names there (API 14 `chatFile`, made the first time), or its files there. */
  appInChat(args: { chatId: string; extensionId: string; existingOnly?: boolean }): Promise<Answer<AppInChat>>
  setOpenWithDefault(args: { key: string; tabKind: string | null }): Promise<unknown>
  /** An installed App switched on or off (161 10-16, every App has its switch): the Apps page's own switch on the desktop, the phone's store on the phone. */
  setEnabled(args: { manifest: ExtensionManifest; enabled: boolean }): Promise<Answer<unknown>>
  /** The account's answer about its Apps was just changed from here: this device asks for it again now. */
  refreshPolicy(): Promise<void>
  /** This device's App page, where its Apps are managed: the far-left rail's 「App」 on the desktop, settings' 「App」 on the phone. */
  openAppsPage(): void
}

const desktop: AppsHere = {
  runs: () => true,
  grantable: (manifest) => manifest,
  installAttachment: (args) => rpc.extensions.installAttachment(args),
  installFromMarket: (args) => rpc.extensions.installFromMarket(args),
  marketOffers: () => rpc.extensions.marketOffers(),
  catalog: () => rpc.extensions.marketOffers(),
  onMarketChanged: (listener) => onMachineEvent(null, marketRefreshedChannel, (refreshed) => { if (refreshed.outcome === 'changed') listener() }),
  groupFileOpener: (args) => rpc.extensions.groupFileOpener(args),
  appInChat: (args) => rpc.extensions.appInChat(args),
  setOpenWithDefault: (args) => rpc.extensions.setOpenWithDefault(args),
  setEnabled: async ({ manifest, enabled }) => {
    try {
      await setAppEnabled(manifest, enabled)
      return { success: true }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
  refreshPolicy: () => rpc.extensions.refreshAppPolicy(),
  openAppsPage: () => {
    revealSessionpage()
    appState.navigation.navigate('apps')
  },
}

const phone: AppsHere = {
  runs: phoneRuns,
  grantable: (manifest) => grantableBy(manifest, PHONE_CAPABILITIES),
  installAttachment: (args) => phoneApps.installAttachment(args),
  installFromMarket: (args) => phoneApps.installFromMarket(args),
  // The catalog first (what the offers are read from), then the listener.
  onMarketChanged: (listener) => phoneApps.market.onRefreshed((refreshed) => { if (refreshed.outcome === 'changed') void phoneMarketCatalog.refresh('phone').then(listener) }),
  marketOffers: async () => {
    try {
      const { entries } = await phoneMarketCatalog.fetch('phone')
      // Only what this phone can use at all (app-redesign §5), as its card's install would say.
      const offers = entries.filter((entry) => entry.compat === null && !entry.deprecated && phoneRuns(entry.manifest))
      return { success: true, data: offers.map((entry) => ({ manifest: entry.manifest, version: entry.version })) }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
  catalog: async () => {
    try {
      const { entries } = await phoneMarketCatalog.fetch('desktop')
      return { success: true, data: entries.filter((entry) => entry.compat === null && !entry.deprecated) }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
  groupFileOpener: async (args) => {
    await phoneApps.ready()
    return groupFileOpener(args)
  },
  appInChat: async (args) => {
    await phoneApps.ready()
    return appInChat(args)
  },
  setOpenWithDefault: async (args) => phoneApps.setOpenWithDefault(args),
  setEnabled: ({ manifest, enabled }) => phoneApps.setEnabled(manifest.id, enabled),
  refreshPolicy: () => edition.apps.refresh(),
  openAppsPage: () => window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'apps' } })),
}

export const appsHere: AppsHere | null = platform.kind === 'electron' ? desktop : platform.capabilities.mobileApps ? phone : null

// The phone reads what it has installed once the page is up, so the cards and the panel know it from the start.
if (appsHere === phone) {
  // What the phone's App auto-update did is told in the bell, as main's is on the desktop (wire-market-refresh.ts).
  phoneApps.onAutoUpdated((pass) => void import('../../session/renderer/features/apps/app-update-notices')
    .then(({ noticeAppsAutoUpdated }) => noticeAppsAutoUpdated(PHONE_HOST, pass)))
  void phoneApps.ready().catch((error: unknown) => log.error({ error: error instanceof Error ? error.message : String(error) }, 'the phone App store could not be read'))
}
