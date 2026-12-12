/** The browser clipboard transport is only reached by the platform adapters. */
export async function writeBrowserClipboardText(value: string): Promise<void> {
  await navigator.clipboard.writeText(value)
}

// @@@blob-first-clipboard (#1892/#1900) - the ClipboardItem value must be an already-resolved Blob: a Promise value needs
// Chrome 122+ and throws at construction on older engines.
export async function writeBrowserClipboardImage(png: Blob): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}
