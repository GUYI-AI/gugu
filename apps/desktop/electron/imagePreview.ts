import { z } from 'zod'
import { invokeRendererImages } from './ipc-bridge'
import { callWindow } from './foundation/server/window-calls'
import { IMAGE_PREVIEW, type ScaleImage } from '../shared/image-preview'
import { screenOf } from '../shared/device-kind'

type MainScaledImage = { bytes: Uint8Array; type: string; width: number; height: number }

/**
 * An image scaled for the desktop's main process by the window's renderer (src/lib/imagePreview.ts scaleImage), where
 * createImageBitmap decodes off every thread anyone waits on. Main never decodes a photo itself: nativeImage decodes on
 * main's own thread, and a 12 MP photo stopped it for 0.2–0.5 s. The window lives as long as the app (closing it hides it
 * to the tray), so main always has a renderer to ask; a renderer that cannot decode the format rejects. An account's
 * process has no renderer: it asks the window, and the picture goes with the call.
 */
export async function rendererScaleImage(bytes: Uint8Array, contentType: string, options: ScaleImage): Promise<MainScaledImage> {
  if (screenOf() !== 'here') return await scaledByWindow(bytes, contentType, options)
  return await invokeRendererImages('scale', { bytes, contentType, ...options }) as MainScaledImage
}

const asked = z.object({
  base64: z.string(), contentType: z.string(),
  fit: z.enum(['width', 'edge']), max: z.number().int().positive(), type: z.enum(['image/webp', 'image/jpeg']), quality: z.number().min(0).max(1).optional(),
})
const answered = z.object({ base64: z.string(), type: z.string(), width: z.number(), height: z.number() })
export type ScaleRequest = z.infer<typeof asked>
export type ScaledByWindow = z.infer<typeof answered>

// Over the link a picture is text, whatever its size (@@@window-pieces).
const asText = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const asBytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'))

async function scaledByWindow(bytes: Uint8Array, contentType: string, options: ScaleImage): Promise<MainScaledImage> {
  const { base64, ...picture } = answered.parse(await callWindow('scaleImage', { base64: asText(bytes), contentType, ...options }))
  return { bytes: asBytes(base64), ...picture }
}

const marking = z.object({ base64: z.string(), contentType: z.string() })
const marked = z.object({ base64: z.string() })
export type MarkRequest = z.infer<typeof marking>
export type MarkedByWindow = z.infer<typeof marked>

/**
 * A generated picture with the AI mark drawn on it, by the window's canvas (src/lib/files/imagePreview.ts
 * markAiPicture): the desktop package ships no decoder of its own for main to draw with.
 */
export async function rendererMarkPicture(bytes: Uint8Array, contentType: string): Promise<Uint8Array> {
  if (screenOf() === 'here') return (await invokeRendererImages('mark', { bytes, contentType }) as { bytes: Uint8Array }).bytes
  return asBytes(marked.parse(await callWindow('markPicture', { base64: asText(bytes), contentType })).base64)
}

/** The window marks a picture an account's process sent it. */
export async function answerMarkPicture(params: unknown): Promise<MarkedByWindow> {
  const { base64, contentType } = marking.parse(params)
  const { bytes } = await invokeRendererImages('mark', { bytes: asBytes(base64), contentType }) as { bytes: Uint8Array }
  return { base64: asText(bytes) }
}

/** The window scales a picture an account's process sent it. */
export async function answerScaleImage(params: unknown): Promise<ScaledByWindow> {
  const { base64, contentType, ...options } = asked.parse(params)
  const { bytes, ...picture } = await invokeRendererImages('scale', { bytes: asBytes(base64), contentType, ...options }) as MainScaledImage
  return { base64: asText(bytes), ...picture }
}

/** An image's preview for main's uploads: the same preview the renderer draws for its own. */
export async function rendererImagePreview(original: Blob, contentType: string): Promise<Blob> {
  const preview = await rendererScaleImage(new Uint8Array(await original.arrayBuffer()), contentType, IMAGE_PREVIEW)
  return new Blob([new Uint8Array(preview.bytes)], { type: preview.type })
}
