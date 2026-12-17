import { useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type RefObject } from 'react'
import { ArrowUp, ComposerMic, X, type IconComponent } from '../../../icons'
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
  start(): void
  cancel(): void
  stop(): void
  send(): void
}
export function ComposerMicrophone({ voice, disabled, icon: Icon = ComposerMic, pulse = voice.recording }: { voice: ComposerVoice; disabled: boolean; icon?: IconComponent; /** The signed phone chat keeps the ring mounted, so it can grow in and fade out. */ pulse?: boolean }) {
  const { translate } = useMessages()
  const MicrophoneButton = voice.button ?? ComposerToolbarButton
  return <MicrophoneButton data-voice-microphone data-denied={voice.denied || undefined}
    data-listening={voice.recording || undefined} disabled={disabled || voice.busy}
    aria-label={translate(voice.recording ? 'voice.stop' : 'voice.start')} onPointerDown={event => event.preventDefault()}
    onClick={voice.recording ? voice.stop : voice.start}>
    {pulse && <span aria-hidden="true" data-phone-mic-pulse
      style={{ '--phone-mic-scale': 1 + 0.32 * (voice.levels.at(-1) ?? 0) } as CSSProperties} />}
    <Icon />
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
