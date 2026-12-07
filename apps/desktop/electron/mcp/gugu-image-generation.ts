import type { RuntimeAuth } from '@gugu/core'
import { z } from 'zod'

export const GENERATE_IMAGE_TOOL = 'generate_image'
export const IMAGE_ROUTE = '/v1/images/generations'
export const IMAGE_EDIT_ROUTE = '/v1/images/edits'

export const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const
/** The fields this tool sets on every request itself: the price is estimated for them, so options cannot change them. */
export const IMAGE_FIXED_FIELDS = ['model', 'prompt', 'size', 'n', 'response_format', 'output_format', 'image'] as const

export const imageGenerationArgs = z.object({
  prompt: z.string().trim().min(1).max(4000).describe('Describe the picture: subject, style, composition, colours'),
  size: z.enum(IMAGE_SIZES).optional().describe('Width x height in pixels, defaults to 1024x1024'),
  image_path: z.string().trim().min(1).optional()
    .describe('To change a picture: its absolute path on this computer (PNG, JPEG or WebP, e.g. one generate_image saved); the prompt says what to change'),
  model: z.string().trim().min(1).max(128).optional()
    .describe('From media_models; omit for the default. Name another only when asked.'),
  options: z.record(z.string(), z.unknown())
    .refine(fields => !Object.keys(fields).some(key => (IMAGE_FIXED_FIELDS as readonly string[]).includes(key)),
      { message: `options cannot set ${IMAGE_FIXED_FIELDS.join(', ')}` })
    .optional().describe('Model-specific fields, passed as they are; not size or format.'),
}).strict()

/** One generated picture, as the gateway's image route answered it: its bytes and their type. */
export type GeneratedImage = { bytes: Uint8Array; contentType: 'image/png' | 'image/jpeg' | 'image/webp' }
/** The picture with the model that made it and the price estimate it was admitted at (CNY; null when unknown). */
export type ImageResult = GeneratedImage & { model: string; price_cny: number | null }

export type ImageRequest = {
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
  /** The service's list for this person: the picture models they can call, each with one picture's price, and the default. */
  models(authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>, signal: AbortSignal): Promise<Record<string, unknown>>
}

/** The picture's type by its first bytes; the gateway's word for it is not trusted. */
export function imageContentType(bytes: Uint8Array): GeneratedImage['contentType'] | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  return null
}
