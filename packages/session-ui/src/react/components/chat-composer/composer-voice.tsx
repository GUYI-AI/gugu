import { useLayoutEffect, useRef, useState, type ComponentType, type RefObject } from 'react'
import { ArrowUp, ComposerMic, X } from '../../../icons'
import { Button } from '@session-ui/react/primitives/button'
import { useMessages } from '../../localization/message-provider'
import './composer-voice.css'
import { ComposerToolbarButton, type ComposerToolbarButtonProps } from './composer-toolbar-button'

export interface ComposerVoice {
  button?: ComponentType<ComposerToolbarButtonProps>
  recording: boolean
  pending?: boolean
  busy: boolean
  denied: boolean
  offline: boolean
  levels: readonly number[]
  /** Where this recording is: opening the microphone, hearing, or writing down the rest. Unset when there is none. */
  phase?: 'prep' | 'live' | 'done'
  /** This recording has written a word. */
  words?: boolean
  /** Recordings that ended in an error so far. */
  failures?: number
  start(): void
  /** While the microphone opens: gives it up, draft untouched. After Stop: stops waiting and keeps the words and audio. */
  dismiss?(): void
  cancel(): void
  stop(): void
  send(): void
}
export function ComposerMicrophone({ voice, disabled }: { voice: ComposerVoice; disabled: boolean }) {
  const { translate } = useMessages()
  const MicrophoneButton = voice.button ?? ComposerToolbarButton
  return <MicrophoneButton data-voice-microphone data-denied={voice.denied || undefined}
    data-listening={voice.recording || undefined} disabled={disabled || voice.busy}
    aria-label={translate(voice.recording ? 'voice.stop' : 'voice.start')} onPointerDown={event => event.preventDefault()}
    onClick={voice.recording ? voice.stop : voice.start}>
    <ComposerMic />
  </MicrophoneButton>
}
export function ComposerRecordingRow({ voice, disabled, phone = false }: { voice: ComposerVoice; disabled: boolean; phone?: boolean }) {
  const { translate } = useMessages()
  const wave = useRef<HTMLDivElement>(null)
  const count = useBarCount(wave)
  // Design 12-03: the wave fills × to ■ from the start; what is not yet heard is a faint dot, louder is darker.
  const levels = [...Array<number>(Math.max(0, count - voice.levels.length)).fill(0), ...voice.levels.slice(-count)]
  return <div data-slot="composer-voice-row">
    <Button variant="ghost" size="base" icon aria-label={translate('voice.cancel')} onClick={voice.cancel}><X /></Button>
    <div ref={wave} data-slot="voice-waveform" aria-hidden="true">{levels.map((level, index) =>
      <i key={index} style={{ height: `${Math.max(2, Math.round(level * 22))}px`, opacity: level < 0.06 ? 0.35 : 0.55 + 0.45 * Math.min(1, level * 1.4) }} />)}</div>
    {voice.offline && <span data-slot="voice-offline">{translate(phone ? 'voice.offlinePhone' : 'voice.offline')}</span>}
    <Button variant="ghost" size="base" icon aria-label={translate('voice.stop')} onClick={voice.stop}><span data-slot="voice-stop-glyph" /></Button>
    <Button variant="primary" size="base" icon aria-label={translate('composer.sendMessage')} disabled={disabled}
      onClick={voice.send}><ArrowUp /></Button>
  </div>
}

/** How many bars (2px wide, 2px apart) fill the wave's width. */
function useBarCount(wave: RefObject<HTMLDivElement | null>) {
  const [count, setCount] = useState(0)
  useLayoutEffect(() => {
    const element = wave.current
    if (!element) return
    const observer = new ResizeObserver(() => setCount(Math.ceil((element.clientWidth + 2) / 4)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [wave])
  return count
}
