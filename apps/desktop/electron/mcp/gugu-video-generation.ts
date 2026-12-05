import type { RuntimeAuth } from '@gugu/core'
import { z } from 'zod'

export const GENERATE_VIDEO_TOOL = 'generate_video'

export const videoGenerationArgs = z.object({
  chat_id: z.string().trim().min(1).describe('Destination chat the agent belongs to'),
  prompt: z.string().trim().min(1).max(4000).describe('Describe the video to generate'),
  durationSeconds: z.number().int().min(1).max(15).optional().describe('Requested duration in seconds, defaults to 5'),
  model: z.enum(['doubao-seedance-2-0', 'wan3.0-video']).optional().describe('Video model, defaults to wan3.0-video'),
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

export interface SessionVideoGeneration {
  available(): boolean
  run(
    input: { chatId: string; callId: string } & Pick<z.infer<typeof videoGenerationArgs>, 'prompt' | 'durationSeconds' | 'model'>,
    authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>,
    signal: AbortSignal,
  ): Promise<z.infer<typeof videoArtifact>>
}
