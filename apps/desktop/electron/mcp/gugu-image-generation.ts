import type { RuntimeAuth } from '@gugu/core'
import { CN_BUILD } from '@gugu/core/shared/region'
import { z } from 'zod'

export const GENERATE_IMAGE_TOOL = 'generate_image'
export const IMAGE_ROUTE = '/v1/images/generations'
export const IMAGE_EDIT_ROUTE = '/v1/images/edits'

/** Square, landscape and portrait at each tier: 1K, 2K and 4K. A model draws the tiers it has; the price is the size's. */
const IMAGE_SIZES = [
  '1024x1024', '1536x1024', '1024x1536',
  '2048x2048', '2560x1440', '1440x2560',
  '4096x4096', '3840x2160', '2160x3840',
] as const
/** The fields this tool sets on every request itself: the price is estimated for them, so options cannot change them. */
const IMAGE_FIXED_FIELDS = ['model', 'prompt', 'size', 'n', 'response_format', 'output_format', 'image'] as const

const imageArgs = z.object({
  prompt: z.string().trim().min(1).max(4000).describe('Describe the picture: subject, style, composition, colours'),
  size: z.enum(IMAGE_SIZES).optional().describe('Width x height in pixels: 1K, 2K or 4K, square, landscape or portrait; defaults to 1024x1024. Larger costs more, and not every model draws every size'),
  image_path: z.string().trim().min(1).optional()
    .describe('To change a picture: its absolute path on this computer (PNG, JPEG or WebP, e.g. one generate_image saved); the prompt says what to change'),
  model: z.string().trim().min(1).max(128).optional()
    .describe('From session_list_models with output_modalities image; omit for the default. Name another only when asked.'),
  options: z.record(z.string(), z.unknown())
    .refine(fields => !Object.keys(fields).some(key => (IMAGE_FIXED_FIELDS as readonly string[]).includes(key)),
      { message: `options cannot set ${IMAGE_FIXED_FIELDS.join(', ')}` })
    .optional().describe('Model-specific fields, passed as they are; not size or format.'),
}).strict()

/**
 * China edition only. A generated picture carries a visible AI notice in the bottom-right corner, which a round crop cuts
 * off a face; `for_avatar` moves it. The image route reads the position from `extra_fields` and can only move it.
 */
export const imageGenerationArgs = CN_BUILD
  ? imageArgs.extend({ for_avatar: z.boolean().optional().describe('true when the picture is to be a face (an avatar): its AI-generated notice is then drawn bottom-centre, where a round crop keeps it.') })
  : imageArgs

/** The model skips an optional argument it is not told about where it chooses the tool. */
export const FACE_HINT = CN_BUILD ? ' Whenever the picture will be anyone\'s avatar or face, you must set for_avatar: true.' : ''

/** The same request with the notice placed for a round crop. */
export function facePlacement(options: Record<string, unknown> | undefined): Record<string, unknown> {
  return { ...options, extra_fields: { ...(options?.extra_fields as object | undefined), aigc_label_position: 'bottom_center' } }
}

/** One generated picture, as the gateway's image route answered it: its bytes and their type. */
export type GeneratedImage = { bytes: Uint8Array; contentType: 'image/png' | 'image/jpeg' | 'image/webp' }
/** The picture with the model that made it and the price estimate it was admitted at (CNY; null when unknown). */
export type ImageResult = GeneratedImage & { model: string; price_cny: number | null }

type ImageRequest = {
  prompt: string
  size: (typeof IMAGE_SIZES)[number]
  model?: string
  /** The picture to change; without it a new one is drawn. */
  image?: GeneratedImage
  options?: Record<string, unknown>
}

export interface SessionImageGeneration {
  available(): boolean
  run(input: ImageRequest, authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>, signal: AbortSignal): Promise<ImageResult>
}

/** The picture's type by its first bytes; the gateway's word for it is not trusted. */
export function imageContentType(bytes: Uint8Array): GeneratedImage['contentType'] | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  return null
}
