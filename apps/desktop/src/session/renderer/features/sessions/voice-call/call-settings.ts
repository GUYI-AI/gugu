import { defaultRealtimeVoicePrompt, defaultSingleVoicePrompt, legacyRealtimeDefault, realtimeVoicePromptMaxLength } from '../../../../../../shared/agent-voice-call'

const key = 'gugu.agentVoiceCall.settings'
type CallSettings = { greetOnConnect: boolean; prompt: string; singlePrompt: string }
let settings: CallSettings = { greetOnConnect: true, prompt: defaultRealtimeVoicePrompt, singlePrompt: defaultSingleVoicePrompt }

function normalizePrompt(value: unknown): string {
  const prompt = typeof value === 'string' ? value.trim() : ''
  return prompt.length <= realtimeVoicePromptMaxLength ? prompt : ''
}

export function readCallSettings(): CallSettings {
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const stored = JSON.parse(raw)
      const prompt = normalizePrompt(stored?.prompt)
      const singlePrompt = normalizePrompt(stored?.singlePrompt)
      settings = {
        greetOnConnect: stored?.greetOnConnect !== false,
        prompt: prompt && prompt !== legacyRealtimeDefault ? prompt : defaultRealtimeVoicePrompt,
        singlePrompt: singlePrompt || defaultSingleVoicePrompt,
      }
    }
  } catch { /* Keep the in-memory settings if storage is unavailable. */ }
  return settings
}

export function updateCallSettings(patch: Partial<CallSettings>): CallSettings {
  settings = { ...readCallSettings(), ...patch }
  try { localStorage.setItem(key, JSON.stringify(settings)) }
  catch { /* Keep the in-memory settings if storage is unavailable. */ }
  return settings
}
