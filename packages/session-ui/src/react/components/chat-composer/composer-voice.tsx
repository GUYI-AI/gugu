import { ArrowUp, Mic, Square, X } from '../../../icons'
import { Button } from '@session-ui/react/primitives/button'
import { useMessages } from '../../localization/message-provider'
import './composer-voice.css'

export interface ComposerVoice {
  recording: boolean
  busy: boolean
  denied: boolean
  offline: boolean
  levels: readonly number[]
  start(): void
  cancel(): void
  stop(): void
  send(): void
}
export function ComposerMicrophone({ voice, disabled }: { voice: ComposerVoice; disabled: boolean }) {
  const { translate } = useMessages()
  return <Button variant="ghost" size="base" icon data-voice-microphone data-denied={voice.denied || undefined}
    disabled={disabled || voice.busy} aria-label={translate('voice.start')} onPointerDown={event => event.preventDefault()}
    onClick={voice.start}><Mic /></Button>
}
export function ComposerRecordingRow({ voice, disabled, phone = false }: { voice: ComposerVoice; disabled: boolean; phone?: boolean }) {
  const { translate } = useMessages()
  return <div data-slot="composer-voice-row">
    <Button variant="ghost" size="base" icon aria-label={translate('voice.cancel')} onClick={voice.cancel}><X /></Button>
    <div data-slot="voice-waveform" aria-hidden="true">{voice.levels.map((level, index) =>
      <i key={index} style={{ height: `${Math.max(2, Math.round(level * 24))}px` }} />)}</div>
    {voice.offline && <span data-slot="voice-offline">{translate(phone ? 'voice.offlinePhone' : 'voice.offline')}</span>}
    <Button variant="ghost" size="base" icon aria-label={translate('voice.stop')} onClick={voice.stop}><Square /></Button>
    <Button variant="primary" size="base" icon aria-label={translate('composer.sendMessage')} disabled={disabled}
      onClick={voice.send}><ArrowUp /></Button>
  </div>
}
