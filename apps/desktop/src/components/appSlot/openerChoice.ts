import type { InstalledApps } from '../../session/renderer/features/apps/installed-apps'
import { localizedManifestText } from '../../session/shared/extensions/catalog'
import type { FileOpenerCandidate } from '../../session/shared/extensions/file-openers'

/** An App as the panel names it to the person: in the interface language, as its manifest says it there. */
export const appNameOf = (candidate: Pick<FileOpenerCandidate, 'app'>, locale: string) => localizedManifestText(candidate.app, locale).name

/** The Apps on this device that may open something: main's list on the desktop, the phone's App store on the phone. */
export const enabledApps = (installed: InstalledApps) => installed.manifests.filter((manifest) => installed.isEnabled(manifest.id))
