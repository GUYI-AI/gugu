import type { SupportedLocale } from '../../../shared/locale'
import type { VoiceInputLanguage } from '../../../shared/device-preferences'

/** The `transcription` fields of the session.update that name a language; empty = the service detects it. */
export interface TranscriptionLanguage { languages?: string[] }

// ISO-639-1 codes: Simplified and Traditional Chinese share `zh`; the script is fixed afterwards by `transcriptScript`.
const FIXED: Record<Exclude<VoiceInputLanguage, 'follow' | 'auto'>, string> = { 'zh-CN': 'zh', 'zh-TW': 'zh', en: 'en', ja: 'ja' }

/** File transcription accepts one language. Do not turn UI hints into a forced choice. */
export function explicitLanguage(choice: VoiceInputLanguage) {
  return choice === 'auto' || choice === 'follow' ? undefined : FIXED[choice]
}

/** Auto leaves detection to the service. Follow uses the UI and preferred OS languages. */
export function transcriptionLanguage(choice: VoiceInputLanguage, locale: SupportedLocale, preferred: readonly string[] = globalThis.navigator?.languages ?? []): TranscriptionLanguage {
  if (choice === 'auto') return {}
  if (choice !== 'follow') return { languages: [FIXED[choice]] }
  if (locale === 'zh-CN') return { languages: ['zh', 'en'] }
  const languages = new Set(['en'])
  for (const tag of preferred) {
    const code = tag.split('-')[0].toLowerCase()
    if (/^[a-z]{2}$/.test(code)) languages.add(code)
    if (languages.size === 3) break
  }
  return { languages: [...languages] }
}

type TranscriptScript = 'simplified' | 'traditional'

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

// A Chinese recording produced Hangul in 3/3 gateway runs and 0/3 with zh + en.
// A shorter excerpt still produced Hangul once with hints. Another Chinese
// recording acquired Hebrew characters. Respect Auto and requested scripts.
export function unexpectedScript(text: string, { languages }: TranscriptionLanguage) {
  return !!languages && ((!languages.includes('ko') && /\p{Script=Hangul}/u.test(text))
    || (!languages.includes('he') && /\p{Script=Hebrew}/u.test(text)))
}
