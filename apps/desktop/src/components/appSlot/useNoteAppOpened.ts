import { useEffect, useRef } from 'react'
import { edition } from '@gugu/edition/renderer'
import { localizedManifestText } from '../../session/shared/extensions/catalog'
import type { ExtensionManifest } from '../../session/shared/extensions/manifest'

/** Tells the edition once that this place shows the App. `manifest` is absent while nothing of it is before the person. */
export function useNoteAppOpened(manifest: ExtensionManifest | undefined, locale: string): void {
  const noted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!manifest || noted.current === manifest.id) return
    noted.current = manifest.id
    edition.shell.noteUse?.({ kind: 'app', id: manifest.id, name: localizedManifestText(manifest, locale).name })
  }, [manifest, locale])
}
