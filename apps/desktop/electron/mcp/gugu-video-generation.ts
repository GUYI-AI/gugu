import type { RuntimeAuth } from '@gugu/core'
import { z } from 'zod'

export const GENERATE_VIDEO_TOOL = 'generate_video'
export const MEDIA_MODELS_TOOL = 'media_models'

export const videoGenerationArgs = z.object({
  chat_id: z.string().trim().min(1).optional()
    .describe('A chat you are a member of, whose folder gets the video; omit for your private chat with your owner'),
  prompt: z.string().trim().min(1).max(4000).describe('Describe the video to generate'),
  durationSeconds: z.number().int().min(1).max(15).optional().describe('Requested duration in seconds, defaults to 5'),
  model: z.string().trim().min(1).max(128).optional()
    .describe('From media_models; omit for the default. Name another only when asked.'),
  options: z.record(z.string(), z.unknown()).optional()
    .describe('Model-specific fields, passed as they are; not resolution or duration.'),
}).strict()

export const mediaModelsArgs = z.object({
  modality: z.enum(['video', 'image']).describe('Which kind of generation model to list'),
}).strict()

export const videoArtifact = z.object({
  type: z.literal('artifact.ready'),
  kind: z.literal('video'),
  index: z.literal(0),
  fileRef: z.object({ item_id: z.string().uuid() }).passthrough(),
  filename: z.string().min(1),
  mimeType: z.literal('video/mp4'),
  durationSeconds: z.number().positive().optional(),
}).passthrough()

/** The published video, with the model it was made by and the price estimate it was admitted at (CNY), when the service said. */
export type VideoResult = z.infer<typeof videoArtifact> & { model?: string; price_cny?: number | null }

export interface SessionVideoGeneration {
  available(): boolean
  run(
    input: { chatId: string; callId: string; prompt: string; durationSeconds?: number; model?: string; options?: Record<string, unknown> },
    authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>,
    signal: AbortSignal,
  ): Promise<VideoResult>
  /** The service's list for this person: the models they can call, each with one call's price estimate, and the default. */
  models(authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>, signal: AbortSignal): Promise<Record<string, unknown>>
}
