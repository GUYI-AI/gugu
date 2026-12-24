import { CN_BUILD } from '@gugu/core/shared/region'

/** The China edition marks AI-written text that leaves the app through a copy (标识办法 art. 4). */
export function withAiNote(text: string, byAi: boolean | undefined, note: string): string {
  return CN_BUILD && byAi && text.trim() ? `${text}\n${note}` : text
}
