import { officialAppOpened } from '../../../shared/product-events'
import { reportProductEvent } from '../../lib/diagnostics/productEvents'
import { useContext, useEffect, useRef } from 'react'
import { edition } from '@gugu/edition/renderer'
import { SurfaceShownContext } from '../../lib/retainedSurface'
import { localizedManifestText } from '../../session/shared/extensions/catalog'
import type { ExtensionManifest } from '../../session/shared/extensions/manifest'

/**
 * Tells the edition each time this place puts the App before the person. Pages are kept while the person is elsewhere,
 * so coming back to one is another opening. It is not before them while its surface is hidden, nor while any of
 * `notOpening` holds (a widget in a message, a frame kept under a later page, a page no slot claims, an App's settings
 * page). Nothing is told while there is no `manifest` to show.
 */
export function useNoteAppOpened(manifest: ExtensionManifest | undefined, locale: string, origin: string | undefined, ...notOpening: unknown[]): void {
  const shown = useContext(SurfaceShownContext)
  const away = !shown || notOpening.some(Boolean)
  const noted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (away) {
      noted.current = undefined
      return
    }
    if (!manifest || noted.current === manifest.id) return
    noted.current = manifest.id
    edition.shell.noteUse?.({ kind: 'app', id: manifest.id, name: localizedManifestText(manifest, locale).name })
    const event = officialAppOpened(manifest.id, origin)
    if (event) reportProductEvent(event)
  }, [away, manifest, locale, origin])
}
