import { normalizeMimeType } from '../imageMime.mjs'

const VOICE_ATTACHMENT_LINE_PREFIX = '[语音] durationMs='
const VOICE_TRANSCRIPT_LINE_PREFIX = '[转写] '

interface VoiceAttachmentMeta {
  fileName: string
  mimeType: string | null
  durationMs: number
  transcript: string
}

export function parseVoiceAttachmentContent(content: string | null): VoiceAttachmentMeta | null {
  if (!content) return null

  const lines = content.replace(/\r\n/g, '\n').split('\n')
  if (lines.length < 3) {
    return null
  }

  const [headerLine, voiceLine, transcriptLine] = lines
  if (
    !headerLine.startsWith('[附件] ') ||
    !voiceLine.startsWith(VOICE_ATTACHMENT_LINE_PREFIX) ||
    !transcriptLine.startsWith(VOICE_TRANSCRIPT_LINE_PREFIX)
  ) {
    return null
  }

  const durationMs = Number(voiceLine.slice(VOICE_ATTACHMENT_LINE_PREFIX.length))
  if (!Number.isInteger(durationMs) || durationMs <= 0) {
    return null
  }

  const rawFileDescriptor = headerLine.slice('[附件] '.length).trim()
  if (!rawFileDescriptor) {
    return null
  }

  const headerMatch = rawFileDescriptor.match(/^(.*?)(?: \(([^()]+)\))?$/)
  if (!headerMatch) {
    return null
  }

  const fileName = headerMatch[1].trim()
  const mimeType = normalizeMimeType(headerMatch[2]) || null
  if (!fileName || !mimeType?.startsWith('audio/')) {
    return null
  }

  const transcript = [transcriptLine.slice(VOICE_TRANSCRIPT_LINE_PREFIX.length), ...lines.slice(3)].join('\n').trim()
  if (!transcript) {
    return null
  }

  return {
    fileName,
    mimeType,
    durationMs,
    transcript,
  }
}

/** What an attachment message says in words: a voice message's transcript, else the caption sent with it. */
export function attachmentWords(content: string | null, caption: string | null | undefined): string | null {
  return parseVoiceAttachmentContent(content)?.transcript ?? caption ?? null
}

export function formatVoiceDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}
