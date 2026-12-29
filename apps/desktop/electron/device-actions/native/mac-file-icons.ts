import type { MacHelperClient } from './mac-helper-client'

/** NSWorkspace renders the icons as a batch. Callers provide paths from the host's own application discovery. */
export async function macFileIcons(helper: MacHelperClient, paths: string[], size: number) {
  const result = await helper.call<{ icons: Array<{ path: string; mimeType: string; data: string }> }>(
    'icons.files', { paths, size }, { timeoutMs: 10_000 },
  )
  return new Map(result.icons.filter(icon => icon.mimeType === 'image/png' && icon.data)
    .map(icon => [icon.path, 'data:image/png;base64,' + icon.data]))
}
