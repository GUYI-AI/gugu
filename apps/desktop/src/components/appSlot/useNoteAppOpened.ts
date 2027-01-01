import { useEffect, useRef } from 'react'
import { edition } from '@gugu/edition/renderer'
import { localizedManifestText } from '../../session/shared/extensions/catalog'
import type { ExtensionManifest } from '../../session/shared/extensions/manifest'

/**
 * Tells the edition once that this place shows the App. Nothing is told while there is no `manifest` to show, or while
 * any of `notOpening` holds: a widget in a message, a frame kept hidden and an App's settings page are not opening it.
 */
export function useNoteAppOpened(manifest: ExtensionManifest | undefined, locale: string, ...notOpening: unknown[]): void {
  const away = notOpening.some(Boolean)
  const noted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (away || !manifest || noted.current === manifest.id) return
    noted.current = manifest.id
    edition.shell.noteUse?.({ kind: 'app', id: manifest.id, name: localizedManifestText(manifest, locale).name })
  }, [away, manifest, locale])
}
