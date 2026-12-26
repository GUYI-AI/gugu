import { rendererLogger } from '@/lib/log'
import { replica, useReplica } from '../../lib/replica'
import { isInstallRefused } from '../../session/shared/extensions/attachment-install'
import { useInstalledApps, type RailApp } from '../../session/renderer/features/apps/installed-apps'
import { appsHere } from '../appSlot/appsHere'
import { HERE_HOST } from '../appSlot/hereHost'
import { sharedAppPackages } from '../appBundle/packageReplicas'
import { installPackageOf, type PackageCard } from '../appBundle/sharedPackages'

const log = rendererLogger('chat/group-apps')

/** A group App of this group: installed here, or only shared here as a card (installed from it when picked). */
type GroupApp = RailApp & { card?: PackageCard; itemId?: string }

/** First matching file ID, by installed App. A failed read omits only that App. Discovery never opens a file. */
export async function appsWithFilesIn(chatId: string, appIds: readonly string[]): Promise<Record<string, string>> {
  if (!appsHere) return {}
  const matches = await Promise.all(appIds.map(async (appId) => {
    try {
      const result = await appsHere!.appInChat({ chatId, extensionId: appId, existingOnly: true })
      if (!result.success) log.warn({ appId, chatId, error: result.error }, 'could not read whether a group App is in this group')
      const file = result.success && result.data && 'files' in result.data ? result.data.files[0] : undefined
      return file ? [appId, file.itemId] as const : null
    } catch (error) {
      log.warn({ appId, chatId, error }, 'could not read whether a group App is in this group')
      return null
    }
  }))
  return Object.fromEntries(matches.filter((entry) => entry !== null))
}

/** The named file or first claimed file in this group's folder, as this account can see it. */
const groupAppsWithFiles = replica({
  name: 'groupAppsWithFiles',
  scope: 'account',
  read: async (_owner: string, chatId: string, appIds: string) => appsWithFilesIn(chatId, appIds.split(' ').filter(Boolean)),
})

/**
 * The group Apps that are in this group, for its side panel (owner 11-27: an App is opened beside the group it is in);
 * null until it is known. An installed App is in the group when the group's folder has a file it opens, however the file
 * got there; one not installed here is in it when its card was shared here.
 */
export function useGroupApps(chatId: string): GroupApp[] | null {
  const installed = useInstalledApps(HERE_HOST)
  // Read only while someone is signed in, as every account replica is; ❌ useAuth: the side panel is in the session page,
  // which has no auth context, so it never read.
  const shared = useReplica(sharedAppPackages, appsHere ? [chatId] : null)
  // Standalone pages already have tiles. For file-backed Apps, discovery only looks; it never opens the App.
  const candidates = installed.state === 'value'
    ? installed.value.appsIn('chat').filter((app) => !installed.value.mainTabOf(app.extensionId))
    : null
  const withFiles = useReplica(groupAppsWithFiles, appsHere && candidates ? [chatId, candidates.map((app) => app.extensionId).join(' ')] : null)
  if (installed.state !== 'value' || !candidates || withFiles.state !== 'value') return null
  const here = candidates.filter((app) => Object.hasOwn(withFiles.value, app.extensionId)).map((app) =>
    installed.value.manifestFor(app.extensionId)?.contributes.tabs.some((tab) => tab.chatFile)
      ? { ...app, itemId: withFiles.value[app.extensionId] } : app)
  const cards = shared.state === 'value'
    ? shared.value.filter((pkg) => !installed.value.manifestFor(pkg.appId) && !installed.value.withheld(pkg.appId))
      .map((pkg): GroupApp => ({ extensionId: pkg.appId, name: pkg.manifest.name, kind: '', iconDataUrl: null, card: pkg.card }))
    : null
  return cards ? [...here, ...cards] : here
}

/** A group App picked in its group's side panel: opened there, or installed from its card first — the card's own install, its consent included. */
export async function openGroupApp(app: GroupApp, chatId: string, open: (appId: string) => void): Promise<void> {
  if (!app.card) return open(app.extensionId)
  if (!appsHere) return
  const result = await appsHere.installAttachment({ ...installPackageOf(app.card), chatId })
  if (!result.success) return log.error({ appId: app.extensionId, error: result.error }, 'the group App picked in its group did not install')
  if (result.data && isInstallRefused(result.data)) return log.info({ appId: app.extensionId, reason: result.data.reason }, 'the group App picked in its group was refused')
  // The person cancelling the install (declined, dismissed, timed out) answers `installed: false`: nothing to open, and
  // opening an App that is not here reads its file as missing.
  if (!result.data?.installed) return log.info({ appId: app.extensionId, outcome: result.data?.outcome }, 'the group App picked in its group was not installed')
  open(app.extensionId)
}
