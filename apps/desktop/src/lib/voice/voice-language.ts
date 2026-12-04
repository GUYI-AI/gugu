import type { SupportedLocale } from '../../../shared/locale'
import type { VoiceInputLanguage } from '../../../shared/device-preferences'

/** The `transcription` fields of the session.update that name a language; empty = the service detects it. */
export interface TranscriptionLanguage { language?: string; prompt?: string }

// The service takes ISO-639-1 codes, so Simplified and Traditional Chinese share `zh`; the prompt names the script.
const FIXED: Record<Exclude<VoiceInputLanguage, 'follow' | 'auto'>, TranscriptionLanguage> = {
  'zh-CN': { language: 'zh', prompt: '以下是简体中文。' },
  'zh-TW': { language: 'zh', prompt: '以下是繁體中文。' },
  en: { language: 'en' },
  ja: { language: 'ja' },
}
const FOLLOW: Record<SupportedLocale, keyof typeof FIXED> = { 'zh-CN': 'zh-CN', 'en-US': 'en' }

export function transcriptionLanguage(choice: VoiceInputLanguage, interfaceLocale: SupportedLocale): TranscriptionLanguage {
  if (choice === 'auto') return {}
  return FIXED[choice === 'follow' ? FOLLOW[interfaceLocale] : choice]
}
