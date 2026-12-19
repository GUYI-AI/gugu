import { useEffect } from 'react'
import { getRendererSession, observeRendererSession } from '@/lib/sessionPublication'
import { readDevicePreferences } from '@/lib/devicePreferences'
import { getLocaleSnapshot } from '@/i18n'
import { RealtimeTranscription, type TranscriptionOptions } from './realtime-transcription'
import type { VoiceAccess } from './voice-access'
import { chooseVoiceModel, voiceModels } from './voice-models'
import { transcriptionLanguage } from './voice-language'

type Factory = () => VoiceAccess
type Callbacks = Omit<TranscriptionOptions, 'connect' | 'language'>
const IDLE_MS = 30000

function selection() {
  const { voiceInputModel: model, voiceInputLanguage: choice } = readDevicePreferences()
  const locale = getLocaleSnapshot().resolvedLocale
  const userId = getRendererSession()?.user.id
  const language = transcriptionLanguage(choice, locale)
  return { userId, model, language, key: JSON.stringify([userId, model, choice, locale, language]) }
}

const WEEK = 7 * 24 * 60 * 60 * 1000
const lastUse = (id: string) => 'gugu.voice.last-use.' + id

export function rememberVoiceUse(id?: string) {
  if (!id) return
  try { localStorage.setItem(lastUse(id), String(Date.now())) } catch { /* Cold start still works. */ }
}

function recent(id: string) {
  try {
    const elapsed = Date.now() - Number(localStorage.getItem(lastUse(id)))
    return elapsed >= 0 && elapsed < WEEK
  } catch { return false }
}

// One warm socket can move between composers. A browser lock prevents a
// second tab in the same device profile from opening its own idle ticket.
interface Standby {
  key: string
  factory: Factory
  client: RealtimeTranscription
  claim(callbacks: Callbacks): VoiceAccess
  close(): void
}
let idle: Standby | undefined

function reserve(factory: Factory, settings: ReturnType<typeof selection>) {
  const access = factory()
  return new Promise<void>(resolve => {
    let handlers: Callbacks | undefined
    const detach = () => {
      idle = undefined
      clearTimeout(timer)
      unsubscribe()
      window.removeEventListener('pagehide', close)
      document.removeEventListener('visibilitychange', hide)
      resolve()
    }
    const close = () => {
      if (idle?.client !== client) return
      detach()
      client.dispose()
      access.dispose()
    }
    const hide = () => { if (document.hidden) close() }
    // Hand the configured client to the recording, including an in-flight
    // handshake. No editor or recording callbacks are held until the press.
    const client = new RealtimeTranscription({
      connect: () => access.connect(), language: settings.language,
      append: text => handlers?.append(text),
      partial: text => handlers?.partial(text),
      changed: state => handlers?.changed(state),
      autoStop: () => handlers?.autoStop?.(),
      completed: () => handlers?.completed?.(),
      recover: (audio, signal) => {
        if (!handlers) throw new Error('No active recording')
        return handlers.recover(audio, signal)
      },
      failure: (kind, reason) => handlers ? handlers.failure(kind, reason) : close(),
    })
    const timer = setTimeout(close, IDLE_MS)
    const unsubscribe = observeRendererSession(({ session }) => {
      if (session?.user.id !== settings.userId) close()
    })
    window.addEventListener('pagehide', close)
    document.addEventListener('visibilitychange', hide)
    idle = { factory, client, key: settings.key, close, claim(callbacks) {
      detach()
      handlers = callbacks
      return access
    } }
    client.preconnect()
  })
}

export function takeVoiceSession(factory: Factory, callbacks: Callbacks) {
  const settings = selection()
  const candidate = idle
  if (candidate?.factory === factory && candidate.key === settings.key && candidate.client.available) {
    return { client: candidate.client, access: candidate.claim(callbacks) }
  }
  candidate?.close()
  const access = factory()
  const client = new RealtimeTranscription({ ...callbacks, connect: () => access.connect(), language: settings.language })
  return { access, client }
}

export function useVoiceStandby(enabled: boolean, factory: Factory) {
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout>
    let active = true
    const prepare = () => {
      const userId = getRendererSession()?.user.id
      if (!userId || !recent(userId) || document.hidden || idle || !navigator.locks) return
      void navigator.locks.request('gugu.voice.standby.' + userId, { ifAvailable: true }, async lock => {
        if (!lock || !active || document.hidden || idle || getRendererSession()?.user.id !== userId) return
        const settings = selection()
        if (chooseVoiceModel(await voiceModels.fetch(), settings.model) !== 'gpt-live-transcribe') return
        if (!active || idle || document.hidden || selection().key !== settings.key) return
        return reserve(factory, settings)
      }).catch(() => { /* Denied locks leave the next press on the cold path. */ })
    }
    // Idle expiry belongs to the session, not this composer. Switching chats
    // reuses the same ticket without extending its lifetime.
    const visit = () => {
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(prepare, 250)
    }
    document.addEventListener('visibilitychange', visit)
    visit()
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visit)
    }
  }, [enabled, factory])
}
