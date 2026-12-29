import { replicaAccount } from '@/lib/replica'
import { voiceCallSpeakers, type VoiceCallPreferences, defaultRealtimeVoicePrompt, defaultSingleVoicePrompt, realtimeVoicePromptMaxLength } from '../../../../../../shared/agent-voice-call'

const shared = 'gugu.agentVoiceCall.settings', keyOf = (account: string) => `${shared}.${account}`
type CallSettings = { greetOnConnect: boolean; prompt: string; singlePrompt: string }
const inMemory = new Map<string, CallSettings>()

/** Every account had the same ones: they become those of the first one shown, the last in use when the app was updated. */
export function takeSharedCallSettings(account: string): void {
  try {
    const older = localStorage.getItem(shared)
    if (older && !Object.keys(localStorage).some(key => key.startsWith(keyOf('')))) localStorage.setItem(keyOf(account), older)
  } catch { /* Storage is unavailable: the account starts with the defaults. */ }
}

function normalizePrompt(value: unknown): string {
  const prompt = typeof value === 'string' ? value.trim() : ''
  return prompt.length <= realtimeVoicePromptMaxLength ? prompt : ''
}

export function readCallSettings(): CallSettings {
  const account = replicaAccount().id ?? ''
  let settings = inMemory.get(account) ?? { greetOnConnect: true, prompt: defaultRealtimeVoicePrompt, singlePrompt: defaultSingleVoicePrompt }
  try {
    const raw = localStorage.getItem(keyOf(account))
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
  const account = replicaAccount().id ?? '', settings = { ...readCallSettings(), ...patch }
  inMemory.set(account, settings)
  try { localStorage.setItem(keyOf(account), JSON.stringify(settings)) }
  catch { /* Keep the in-memory settings if storage is unavailable. */ }
  return settings
}

export type CallMode = 'single' | 'dual'

type CallDefaults = {
  mode: CallMode | null
  preferences: VoiceCallPreferences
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
