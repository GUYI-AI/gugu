import { voiceCallSpeakers, type VoiceCallPreferences, defaultRealtimeVoicePrompt, defaultSingleVoicePrompt, realtimeVoicePromptMaxLength } from '../../../../../../shared/agent-voice-call'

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
        prompt: prompt || defaultRealtimeVoicePrompt,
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

type CallDefaults = {
  mode: 'single' | 'dual' | null
  preferences: VoiceCallPreferences
  noticeAccepted: boolean
}

const memory = new Map<string, CallDefaults>()

export function readCallDefaults(owner: string): CallDefaults {
  const key = `gugu.agentVoiceCall.defaults.${owner}`
  let stored = memory.get(owner)
  if (!stored) {
    try { stored = JSON.parse(localStorage.getItem(key) ?? 'null') }
    catch { /* Use defaults when storage is unavailable. */ }
  }
  const { speaker, rate } = stored?.preferences ?? {}
  return {
    mode: stored?.mode === 'single' || stored?.mode === 'dual' ? stored.mode : null,
    noticeAccepted: stored?.noticeAccepted === true,
    preferences: {
      speaker: typeof speaker === 'string' && Object.hasOwn(voiceCallSpeakers, speaker)
        ? speaker as keyof typeof voiceCallSpeakers : 'default',
      rate: typeof rate === 'number' && Number.isInteger(rate) && rate >= -25 && rate <= 50 && rate % 5 === 0 ? rate : 0,
    },
  }
}

export function saveCallDefaults(owner: string, patch: Partial<CallDefaults>): CallDefaults {
  const next = { ...readCallDefaults(owner), ...patch }
  try {
    localStorage.setItem(`gugu.agentVoiceCall.defaults.${owner}`, JSON.stringify(next))
    memory.delete(owner)
  } catch {
    memory.set(owner, next)
  }
  return next
}
