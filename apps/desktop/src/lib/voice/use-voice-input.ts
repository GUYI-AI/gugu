import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { ComposerVoice, PromptEditorRef } from '@gugu/session-ui/react/components'
import { notify, dismissNotice } from '@/lib/notices'
import { creditExhaustionPrompt } from '@/lib/billing/creditExhaustion'
import { platform } from '@/platform'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { getRendererSession, observeRendererSession } from '@/lib/sessionPublication'
import { translateSessionMessage as translate } from '@renderer/localization/locale-store'
import { captureMicrophone, type MicrophoneCapture } from './microphone'
import { openVoiceJournal } from './voice-journal'
import { RealtimeTranscription, type VoiceFailure, type VoiceState } from './realtime-transcription'

import type { VoiceAccess } from './voice-access'
import { createGatewayVoiceAccess } from './voice-models'
import { transcriptConverter, transcriptionLanguage, transcriptScript } from './voice-language'
import { link } from '@/lib/connection/link'
import { readDevicePreferences } from '@/lib/devicePreferences'
import { getLocaleSnapshot, i18n } from '@/i18n'
import { openCreditSettings } from '@/lib/billing/settingsDestination'

type Draft = NonNullable<ReturnType<PromptEditorRef['beginDictation']>>
interface Run { abort: AbortController; draft: Draft; access: VoiceAccess; userId?: string; client?: RealtimeTranscription; microphone?: MicrophoneCapture; finishing?: Promise<boolean>; failed: boolean }
const IDLE: VoiceState = { recording: false, pending: false, offline: false }
/** Levels kept for the recording row's wave: a bar is 2px wide and 2px apart, so 600 fill a 2400px row. */
const LEVELS = 600

export function useVoiceInput(editor: RefObject<PromptEditorRef | null>, createAccess: () => VoiceAccess = createGatewayVoiceAccess, enabled = true, placement?: Parameters<PromptEditorRef['beginDictation']>[0]) {
  const [state, setState] = useState(IDLE)
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false)
  const [levels, setLevels] = useState<readonly number[]>([])
  const current = useRef<Run | null>(null)
  const shown = useContext(SurfaceShownContext)
  const cancel = useCallback((restore = true) => {
    const run = current.current
    current.current = null
    if (run) {
      run.abort.abort(); run.client?.dispose(); run.access.dispose()
      if (restore) run.draft.restore()
      else run.draft.partial('')
    }
    setState(IDLE); setBusy(false); setLevels([])
  }, [])
  const failed = useCallback((kind: VoiceFailure, reason?: string) => {
    const run = current.current
    if (!run) return
    if (kind === 'offline-timeout') { if (!run.microphone) run.abort.abort() }
    else { run.failed = true; cancel(false) }
    // The service has no voice route here: retrying cannot help, so say only that.
    if (reason === 'model_unavailable') { notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.unavailable') }); return }
    if (kind === 'device-free-credits-full') {
      notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.failed'),
        description: () => i18n.t('usage.na.deviceFull', { ns: 'settings' }),
        action: { label: () => translate('subscriptions.gugu.manage'), onClick: openCreditSettings } })
      return
    }
    if (reason === 'credits_exhausted' || reason === 'no_credits') {
      const { text, action } = creditExhaustionPrompt(translate)
      notify({ key: 'voice-input', ongoing: true, tier: 'error', title: text, action })
      return
    }
    const descriptionKey = kind === 'offline-timeout' ? 'voice.offlineTimeout'
      : reason === 'signed_out' ? 'guguCatalog.reason.signed-out'
      : reason === 'membership_required' ? 'guguCatalog.reason.membership-required'
      : reason === 'forbidden' ? 'voice.personalIdentity' : 'voice.failedDescription'
    notify({ key: 'voice-input', ongoing: true, tier: 'error', title: () => translate('voice.failed'),
      description: () => translate(descriptionKey) })
  }, [cancel])
  const start = useCallback(async () => {
    if (!enabled || current.current) return
    const draft = editor.current?.beginDictation(placement)
    if (!draft) return
    const run: Run = { abort: new AbortController(), draft, access: createAccess(), userId: getRendererSession()?.user.id, failed: false }
    current.current = run; setBusy(true)
    // A new attempt: the last one's failure card is over (kept in the bell), so a failure now arrives as a new one.
    dismissNotice('voice-input')
    const runFailed = (kind: VoiceFailure, reason?: string) => { if (current.current === run) failed(kind, reason) }
    try {
      const choice = readDevicePreferences().voiceInputLanguage
      const converter = transcriptConverter(transcriptScript(choice, getLocaleSnapshot().resolvedLocale))
      const journal = await openVoiceJournal(crypto.randomUUID())
      const convert = await converter
      if (current.current !== run) { await journal.clear(); return }
      const client = new RealtimeTranscription({ connect: () => run.access.connect(), language: transcriptionLanguage(choice), journal, stopCapture: () => run.microphone?.stop() ?? Promise.resolve(), append: text => flushSync(() => draft.append(convert(text))), partial: text => draft.partial(convert(text)), failure: runFailed,
        changed: next => { if (current.current === run) setState(next) },
        completed: () => {
          if (current.current !== run || run.finishing) return
          run.access.dispose(); current.current = null; setState(IDLE); setBusy(false); setLevels([])
        } })
      run.client = client
      // Start local capture even when the network is unavailable; PCM is journaled before it is sent.
      void client.start()
      if (current.current !== run) return
      run.microphone = await captureMicrophone(run.abort.signal, (pcm, level) => {
        if (current.current !== run) return
        client.audio(pcm)
        setLevels(previous => [...previous.slice(1 - LEVELS), level])
      }, () => runFailed('transcription'))
      if (current.current !== run) { await run.microphone.stop(); return }
      setDenied(false); setBusy(false)
    } catch (error) {
      if (run.abort.signal.aborted) return
      const permission = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)
      setDenied(permission)
      cancel(false)
      notify({ key: 'voice-input', ongoing: true, tier: 'error',
        title: () => translate(permission ? 'voice.denied' : 'voice.failed'),
        description: () => translate(permission ? 'voice.deniedDescription' : 'voice.failedDescription'),
        action: permission ? { label: () => translate('voice.openSettings'), onClick: () => {
          void platform.openSystemPermissionSettings('microphone')
        } } : undefined })
    }
  }, [createAccess, editor, enabled, cancel, failed, placement])
  const finish = useCallback((): Promise<boolean> => {
    const run = current.current
    if (!run) return Promise.resolve(false)
    if (run.finishing) return run.finishing
    setBusy(true)
    run.finishing = (async () => {
      try {
        await run.microphone?.stop()
        await run.client?.finish()
        if (current.current !== run) return false
        run.access.dispose()
        current.current = null; setState(IDLE); setBusy(false); setLevels([])
        return !run.failed
      } catch { failed('transcription'); return false }
    })()
    return run.finishing
  }, [failed])
  useEffect(() => {
    const online = () => current.current?.client?.reconnectNow()
    const unsubscribe = observeRendererSession(({ session }) => {
      const run = current.current
      if (run && run.userId !== session?.user.id) failed('transcription', 'signed_out')
    })
    const stopBack = link.onBack(online)
    return () => { stopBack(); unsubscribe(); cancel(false) }
  }, [cancel, failed])
  useEffect(() => { if ((!enabled || !shown) && current.current) void finish() }, [enabled, shown, finish])
  const voice: ComposerVoice = { ...state, busy: busy || state.pending && !state.recording, denied, levels, start: () => { void start() }, cancel: () => cancel(),
    stop: () => { void finish() }, send: () => {} }
  return { voice, finish, active: () => current.current !== null }
}
