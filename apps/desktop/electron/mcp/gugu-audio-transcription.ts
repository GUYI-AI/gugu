import type { RuntimeAuth } from '@gugu/core'
import { extensionOf, normalizeMimeType } from '@gugu/core/shared/imageMime.mjs'
import { markdownLiteral } from '@gugu/core/shared/markdownLiteral'
import type { FileHandle } from '@gugu/core/shared/fileResolver'
import { z } from 'zod'

export const TRANSCRIBE_AUDIO_TOOL = 'transcribe_audio'
export const TRANSCRIPTION_ROUTE = '/v1/audio/transcriptions'
export const TRANSCRIPT_CONTENT_TYPE = 'text/markdown'
const MAX_AUDIO_BYTES = 25_000_000
const FORMATS = new Map(Object.entries({
  flac: 'audio/flac', mp3: 'audio/mpeg', mpga: 'audio/mpeg', mpeg: 'audio/mpeg', m4a: 'audio/mp4',
  mp4: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm',
}))

export const transcriptionArgs = z.object({
  audioRef: z.union([
    z.object({ item_id: z.string().uuid() }).strict(),
    z.object({ attachment_id: z.string().uuid() }).strict(),
  ]).describe('A readable audio file in a chat folder, by file or attachment ID.'),
  diarize: z.boolean().optional().describe('Include speaker labels and timestamps when the session supports them.'),
}).strict()

export interface SessionAudioTranscription {
  available(diarize?: boolean): boolean
  run(file: File, diarize: boolean, authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>, signal: AbortSignal): Promise<Uint8Array>
}

export async function readTranscriptionAudio(source: FileHandle, signal?: AbortSignal): Promise<File> {
  const { file_name: filename, size_bytes: size, content_type: declaredType } = source.revision
  const format = FORMATS.get(extensionOf(filename))
  const mime = normalizeMimeType(declaredType)
  if (!format || !(mime.startsWith('audio/') || mime === 'application/octet-stream' ||
    mime === 'video/mp4' || mime === 'video/webm')) {
    throw new Error('Transcription requires a supported audio file')
  }
  if (size <= 0 || size > MAX_AUDIO_BYTES) throw new Error('Transcription requires a file of 1 to 25,000,000 bytes')
  const bytes = new Uint8Array(size)
  let offset = 0
  for await (const chunk of source.stream()) {
    signal?.throwIfAborted()
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (offset !== size) throw new Error('The audio file changed during the read')
  await source.acknowledgement?.()
  return new File([bytes], filename, { type: format })
}

export function transcriptionFilename(filename: string): string {
  const stem = filename.replace(/\.[^.]+$/, '').replace(/[\\/\s]+/g, ' ').trim()
  return `${stem.slice(0, 90) || 'Audio'} transcript.md`
}

const responseSchema = z.object({ text: z.string().trim().min(1) })
const diarizedResponseSchema = responseSchema.extend({
  segments: z.array(z.object({
    start: z.number().finite().nonnegative(),
    end: z.number().finite().nonnegative(),
    speaker: z.string().min(1),
    text: z.string().trim().min(1),
  }).refine(segment => segment.end >= segment.start)).min(1),
})

function timestamp(seconds: number): string {
  const rounded = Math.floor(seconds)
  const minutes = Math.floor(rounded / 60)
  return `${String(minutes).padStart(2, '0')}:${String(rounded % 60).padStart(2, '0')}`
}

export function transcriptionMarkdown(result: unknown, diarize: boolean): Uint8Array {
  const error = 'The transcription gateway returned an invalid transcript'
  const encode = (text: string) => new TextEncoder().encode(`# Transcript\n\n${text}\n`)
  if (diarize) {
    const parsed = diarizedResponseSchema.safeParse(result)
    if (!parsed.success) throw new Error(error)
    const lines = parsed.data.segments.map(segment =>
      `${timestamp(segment.start)}–${timestamp(segment.end)} · **${markdownLiteral(segment.speaker)}**: ${markdownLiteral(segment.text)}`)
    return encode(lines.join('\n\n'))
  }
  const parsed = responseSchema.safeParse(result)
  if (!parsed.success) throw new Error(error)
  return encode(markdownLiteral(parsed.data.text))
}
