import { z } from 'zod'

export const GENERATE_IMAGE_TOOL = 'generate_image'
export const IMAGE_ROUTE = '/v1/images/generations'

export const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const

export const imageGenerationArgs = z.object({
  prompt: z.string().trim().min(1).max(4000).describe('Describe the picture: subject, style, composition, colours'),
  size: z.enum(IMAGE_SIZES).optional().describe('Width x height in pixels, defaults to 1024x1024'),
}).strict()

/** One generated picture, as the gateway's image route answered it: its bytes and their type. */
export type GeneratedImage = { bytes: Uint8Array; contentType: 'image/png' | 'image/jpeg' | 'image/webp' }

export interface SessionImageGeneration {
  available(): boolean
  run(input: { prompt: string; size: (typeof IMAGE_SIZES)[number] }, signal: AbortSignal): Promise<GeneratedImage>
}

/** The picture's type by its first bytes; the gateway's word for it is not trusted. */
export function imageContentType(bytes: Uint8Array): GeneratedImage['contentType'] | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  return null
}
