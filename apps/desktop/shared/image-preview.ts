export type ScaleImage = { fit: 'width' | 'edge'; max: number; type: 'image/webp' | 'image/jpeg'; quality?: number }
export type ScaledImage = { blob: Blob; width: number; height: number }

/** An image's preview: 560 px wide at most. Drawn where the sender has a canvas: the phone, the web, and the desktop window for its main process too. */
export const IMAGE_PREVIEW: ScaleImage = { fit: 'width', max: 560, type: 'image/webp' }
