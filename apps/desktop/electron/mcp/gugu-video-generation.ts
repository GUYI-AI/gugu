import type { RuntimeAuth } from '@gugu/core'
import { z } from 'zod'

export const GENERATE_VIDEO_TOOL = 'generate_video'

export const videoGenerationArgs = z.object({
  prompt: z.string().trim().min(1).max(4000).describe('Describe the video to generate'),
  durationSeconds: z.number().int().min(1).max(15).optional().describe('Requested duration in seconds, defaults to 5'),
  model: z.string().trim().min(1).max(128).optional()
    .describe('From session_list_models with output_modalities video; omit for the default. Name another only when asked.'),
  options: z.record(z.string(), z.unknown()).optional()
    .describe('Model-specific fields, passed as they are; not resolution, size or duration. Portrait: { ratio: "9:16" }.'),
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
type VideoResult = z.infer<typeof videoArtifact> & { model?: string; price_cny?: number | null }

export interface SessionVideoGeneration {
  available(): boolean
  run(
    input: { chatId: string; callId: string; prompt: string; durationSeconds?: number; model?: string; options?: Record<string, unknown> },
    authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>,
    signal: AbortSignal,
  ): Promise<VideoResult>
}
