import type { SupportedLocale } from '../../../shared/locale'
import type { VoiceInputLanguage } from '../../../shared/device-preferences'

/** The `transcription` fields of the session.update that name a language; empty = the service detects it. */
export interface TranscriptionLanguage { language?: string }

// ISO-639-1 codes: Simplified and Traditional Chinese share `zh`; the script is fixed afterwards by `transcriptScript`.
const FIXED: Record<Exclude<VoiceInputLanguage, 'follow' | 'auto'>, string> = { 'zh-CN': 'zh', 'zh-TW': 'zh', en: 'en', ja: 'ja' }

/** Only a language the user picked is sent; the default (`follow`) and `auto` leave detection to the service. */
export function transcriptionLanguage(choice: VoiceInputLanguage): TranscriptionLanguage {
  return choice === 'follow' || choice === 'auto' ? {} : { language: FIXED[choice] }
}

export type TranscriptScript = 'simplified' | 'traditional'

/** The Chinese script transcripts are converted to: the picked one, else the interface's under `follow`. */
export function transcriptScript(choice: VoiceInputLanguage, interfaceLocale: SupportedLocale): TranscriptScript | undefined {
  if (choice === 'zh-CN' || (choice === 'follow' && interfaceLocale === 'zh-CN')) return 'simplified'
  if (choice === 'zh-TW') return 'traditional'
  return undefined
}

/** Loads the OpenCC tables only when a script is wanted; cn2t is ~1.1 MB, t2cn ~110 KB. */
export async function transcriptConverter(script: TranscriptScript | undefined): Promise<(text: string) => string> {
  if (script === 'simplified') return (await import('opencc-js/t2cn')).Converter({ from: 'tw', to: 'cn' })
  if (script === 'traditional') return (await import('opencc-js/cn2t')).Converter({ from: 'cn', to: 'tw' })
  return text => text
}
