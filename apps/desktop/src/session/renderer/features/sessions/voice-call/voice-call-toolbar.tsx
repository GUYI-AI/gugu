import { useId, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Hint } from '@/components/ui/Tooltip'
import { EndCall, Mic, Play, Settings, SoundWave } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import type { VoiceCallPreferences } from '../../../../../../shared/agent-voice-call'

const voices = ['default', 'xiaohe', 'vivi', 'yunzhou', 'xiaotian'] as const

export function VoiceCallToolbar({ connecting, muted, level, preferences, onMute, onEnd, onPreferences, onPreview, activeDual, mode, onMode }: {
  activeDual: boolean
  mode?: 'single' | 'dual'
  onMode: (mode: 'single' | 'dual') => void
  connecting: boolean
  muted: boolean
  level: number
  preferences: VoiceCallPreferences
  onMute: () => void
  onEnd: () => void
  onPreferences: (value: VoiceCallPreferences) => void
  onPreview: (value: VoiceCallPreferences) => boolean
}) {
  const { translate } = useSessionMessages()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [previewBusy, setPreviewBusy] = useState(false)
  const settingsId = useId()
  const settingsLabel = translate('voice.call.settings')
  const muteLabel = translate(muted ? 'voice.call.unmute' : 'voice.call.mute')
  const endLabel = translate('voice.call.end')
  return (
    <section data-voice-call-toolbar aria-label={translate('voice.call.start')} className="w-max max-w-full overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] shadow-lg">
      <div className="flex items-center gap-2 px-2 py-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--primary)] text-[var(--primary-fg)]"><SoundWave size={17} /></span>
        <div className="min-w-0 px-2">
          <span role="status" className="block truncate text-xs font-medium">{translate(connecting ? 'voice.call.connecting' : activeDual ? 'voice.call.activeDual' : 'voice.call.active')}</span>
          <div aria-hidden="true" className="mt-1 flex h-2 items-center gap-px text-[var(--text-secondary)] motion-reduce:hidden">
            {[0.15, 0.4, 0.6, 0.85, 1, 0.65, 0.35, 0.2].map((weight, index) => (
              <i key={index} className="h-2 w-[2px] rounded-full bg-current transition-transform" style={{ transform: `scaleY(${0.25 + 0.75 * level * weight})` }} />
            ))}
          </div>
        </div>
        <Hint label={settingsLabel} side="bottom"><Button type="button" size="icon" variant="ghost" aria-label={settingsLabel} aria-expanded={settingsOpen} aria-controls={settingsId} disabled={connecting} onClick={() => { setSettingsOpen(!settingsOpen); setPreviewBusy(false) }}><Settings size={17} /></Button></Hint>
        <Hint label={muteLabel} side="bottom"><Button type="button" size="icon" variant="ghost" className="relative" aria-label={muteLabel} disabled={connecting} aria-pressed={muted} onClick={onMute}><Mic size={17} />{muted && <span aria-hidden="true" className="pointer-events-none absolute h-px w-5 -rotate-45 bg-current" />}</Button></Hint>
        <Hint label={endLabel} side="bottom"><Button type="button" size="icon" variant="danger" className="rounded-full" aria-label={endLabel} onClick={onEnd}><EndCall size={17} /></Button></Hint>
      </div>
      {settingsOpen && <div id={settingsId} className="w-[min(20rem,100%)] border-t border-[var(--border)] p-3">
        {mode && <div className="mb-3 grid grid-cols-2 gap-2" role="group" aria-label={translate('voice.call.nextMode')}>
          <span className="col-span-2 text-xs text-[var(--text-secondary)]">{translate('voice.call.nextMode')}</span>
          {(['dual', 'single'] as const).map(value => <Button key={value} type="button" size="sm"
            variant={mode === value ? 'secondary' : 'ghost'} aria-pressed={mode === value} onClick={() => onMode(value)}>
            {translate(`voice.call.mode.${value}`)}
          </Button>)}
          {activeDual && <span className="col-span-2 text-xs text-[var(--text-secondary)]">{translate('voice.call.nextVoice')}</span>}
        </div>}
        <label className="mb-3 flex items-center gap-3 text-xs">
          {translate('voice.call.rate')}
          <input type="range" min={-25} max={50} step={5} value={preferences.rate} className="min-w-0 flex-1 accent-[var(--primary)]" onChange={event => onPreferences({ ...preferences, rate: event.currentTarget.valueAsNumber })} />
          <span className="w-10 text-right tabular-nums">{((100 + preferences.rate) / 100).toFixed(2)}×</span>
        </label>
        <div className="mb-2 text-xs text-[var(--text-secondary)]" id={`${settingsId}-voices`}>{translate('voice.call.speaker')}</div>
        <div role="group" aria-labelledby={`${settingsId}-voices`} className="grid grid-cols-2 gap-2">
          {voices.map(speaker => {
            const name = translate(`voice.call.${speaker}`)
            const selected = speaker === preferences.speaker
            return <div key={speaker} className={`flex min-w-0 items-center rounded-[var(--radius-control)] border ${selected ? 'border-[var(--border-strong)] bg-[var(--muted)]' : 'border-[var(--border)]'}`}>
              <Button type="button" variant="ghost" size="sm" className="min-w-0 flex-1 justify-start px-2 text-xs" aria-pressed={selected} onClick={() => onPreferences({ ...preferences, speaker })}>{name}</Button>
              <Hint label={translate('voice.call.preview', { voice: name })}><Button type="button" size="icon" variant="ghost" aria-label={translate('voice.call.preview', { voice: name })} onClick={() => setPreviewBusy(!onPreview({ ...preferences, speaker }))}><Play size={14} /></Button></Hint>
            </div>
          })}
        </div>
        {previewBusy && <div className="mt-2 text-xs text-[var(--text-secondary)]" role="status">{translate('voice.call.previewBusy')}</div>}
      </div>}
    </section>
  )
}
