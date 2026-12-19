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
// Cover a two-minute reading pause plus a short margin with one ticket.
// Expiry never starts a replacement connection.
const IDLE_MS = 135_000
const VISIT_MS = 250

function selection() {
  const { voiceInputModel: model, voiceInputLanguage: choice } = readDevicePreferences()
  const locale = getLocaleSnapshot().resolvedLocale
  const userId = getRendererSession()?.user.id
  const language = transcriptionLanguage(choice, locale)
  return { userId, model, language, key: JSON.stringify([userId, model, choice, locale, language]) }
}

const WEEK = 7 * 24 * 60 * 60 * 1000
const lastUse = (id: string) => 'gugu.voice.last-use.' + id
const lastPreconnect = (id: string) => 'gugu.voice.last-preconnect.' + id

export function rememberVoiceUse(id?: string) {
  if (!id) return
  try {
    localStorage.setItem(lastUse(id), String(Date.now()))
    localStorage.removeItem(lastPreconnect(id))
  } catch { /* Cold start still works. */ }
}

/**
 * An idle connection costs the voice service as much as a recording, and people change chats far more often than they
 * dictate. So after one that went unused, wait as long again as the last dictation was ago when it opened. Someone who
 * dictates every few minutes keeps getting them. Someone who does not gets fewer and fewer: nine in the first eight hours.
 * Kept for the account in this profile, so another tab or a reload does not start over.
 */
function due(id: string) {
  try {
    const now = Date.now()
    const used = Number(localStorage.getItem(lastUse(id)))
    const opened = Number(localStorage.getItem(lastPreconnect(id)) ?? used)
    return now >= used && now - used < WEEK && now - opened >= opened - used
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
let visibleComposers = 0
let leaving: ReturnType<typeof setTimeout> | undefined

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
      append: segments => handlers?.append(segments),
      partial: segments => handlers?.partial(segments),
      changed: state => handlers?.changed(state),
      autoStop: () => handlers?.autoStop?.(),
      completed: () => handlers?.completed?.(),
      // Only a recording uses the file endpoint, and the press that starts it brings the handlers.
      files: {
        open: signal => handlers!.files.open(signal),
        transcribe: (audio, before, signal) => handlers!.files.transcribe(audio, before, signal),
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

export function useVoiceStandby(visible: boolean, factory: Factory, busy = false) {
  useEffect(() => {
    if (!visible) return
    visibleComposers++
    clearTimeout(leaving)
    return () => {
      // Let a quick chat switch reuse the socket. Outside the composer,
      // release it without waiting for the full reading window.
      if (--visibleComposers === 0 && idle) {
        const candidate = idle
        leaving = setTimeout(() => candidate.close(), VISIT_MS)
      }
    }
  }, [visible])

  useEffect(() => {
    if (!visible || busy) return
    let timer: ReturnType<typeof setTimeout>
    let active = true
    const prepare = () => {
      const userId = getRendererSession()?.user.id
      if (!userId || !due(userId) || document.hidden || idle || !navigator.locks) return
      void navigator.locks.request('gugu.voice.standby.' + userId, { ifAvailable: true }, async lock => {
        if (!lock || !active || document.hidden || idle || getRendererSession()?.user.id !== userId) return
        const settings = selection()
        const list = await voiceModels.fetch()
        const model = chooseVoiceModel(list, settings.model)
        if (!list.models.find(({ id }) => id === model)?.preconnect) return
        if (!active || idle || document.hidden || selection().key !== settings.key) return
        localStorage.setItem(lastPreconnect(userId), String(Date.now()))
        return reserve(factory, settings)
      }).catch(() => { /* A denied lock, an unreadable list or full storage leaves the next press on the cold path. */ })
    }
    // Idle expiry belongs to the session, not this composer. Switching chats
    // reuses the same ticket without extending its lifetime.
    const visit = () => {
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(prepare, VISIT_MS)
    }
    document.addEventListener('visibilitychange', visit)
    visit()
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visit)
    }
  }, [visible, busy, factory])
}
