import { useId, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, DropdownMenuRadioItem } from '@/components/ui/Menu'
import { Switch } from '@/components/ui/Switch'
import { Hint } from '@/components/ui/Tooltip'
import { ChevronDown, EndCall, Mic, Play, Settings, SoundWave } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import type { VoiceCallPreferences } from '../../../../../../shared/agent-voice-call'
import { readCallSettings, updateCallSettings } from './call-settings'
import { RealtimePromptButton } from './realtime-prompt-button'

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
  const [notice, setNotice] = useState<'previewBusy' | 'nextVoice' | null>(null)
  const [greetOnConnect, setGreetOnConnect] = useState(() => readCallSettings().greetOnConnect)
  const settingsId = useId()
  const settingsLabel = translate('voice.call.settings')
  const muteLabel = translate(muted ? 'voice.call.unmute' : 'voice.call.mute')
  const endLabel = translate('voice.call.end')
  const voiceName = translate(`voice.call.${preferences.speaker}`)
  const changeVoice = (value: VoiceCallPreferences) => {
    onPreferences(value)
    setNotice(activeDual ? 'nextVoice' : null)
  }
  return (
    <section data-voice-call-toolbar aria-label={translate('voice.call.start')} className="w-max max-w-full overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] shadow-[var(--shadow-popover)]">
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
        <Hint label={settingsLabel} side="bottom"><Button type="button" size="icon" variant="ghost" aria-label={settingsLabel} aria-expanded={settingsOpen} aria-controls={settingsOpen ? settingsId : undefined} disabled={connecting} onClick={() => { setSettingsOpen(!settingsOpen); setNotice(null) }}><Settings size={17} /></Button></Hint>
        <Hint label={muteLabel} side="bottom"><Button type="button" size="icon" variant="ghost" className="relative" aria-label={muteLabel} disabled={connecting} aria-pressed={muted} onClick={onMute}><Mic size={17} />{muted && <span aria-hidden="true" className="pointer-events-none absolute h-px w-5 -rotate-45 bg-current" />}</Button></Hint>
        <Hint label={endLabel} side="bottom"><Button type="button" size="icon" variant="danger" className="rounded-full" aria-label={endLabel} onClick={onEnd}><EndCall size={17} /></Button></Hint>
      </div>
      {settingsOpen && <div id={settingsId} className="w-64 max-w-full space-y-1 border-t border-[var(--border)] px-3 py-2">
        {mode && <div className="flex items-center justify-between gap-2 text-xs" role="group" aria-label={translate('voice.call.nextMode')}>
          <span>{translate('voice.call.nextMode')}</span>
          <div className="flex shrink-0 items-center gap-0.5 rounded-[var(--radius-control)] bg-[var(--muted)] p-0.5">
            {(['dual', 'single'] as const).map(value => <Button key={value} type="button" size="sm"
              variant={mode === value ? 'secondary' : 'ghost'} className="px-2" aria-pressed={mode === value} onClick={() => onMode(value)}>
              {translate(`voice.call.mode.${value}`)}
            </Button>)}
          </div>
        </div>}
        <div className="flex min-h-9 items-center justify-between gap-2 text-xs">
          <span>{translate('voice.call.speaker')}</span>
          <div className="flex min-w-0 items-center gap-0.5">
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger render={<Button type="button" size="sm" variant="ghost" className="min-w-0 px-2"
                aria-label={`${translate('voice.call.speaker')} ${voiceName}`}>
                <span className="truncate">{voiceName}</span><ChevronDown className="size-3.5 text-[var(--text-secondary)]" aria-hidden />
              </Button>} />
              <DropdownMenu.Content align="end">
                <DropdownMenu.RadioGroup value={preferences.speaker} onValueChange={speaker => changeVoice({ ...preferences, speaker })}>
                  {voices.map(speaker => <DropdownMenuRadioItem key={speaker} value={speaker}>{translate(`voice.call.${speaker}`)}</DropdownMenuRadioItem>)}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            <Hint label={translate('voice.call.preview', { voice: voiceName })}>
              <Button type="button" size="icon" variant="ghost" aria-label={translate('voice.call.preview', { voice: voiceName })}
                onClick={() => setNotice(onPreview(preferences) ? null : 'previewBusy')}><Play className="size-3.5" /></Button>
            </Hint>
          </div>
        </div>
        <label className="flex min-h-9 items-center gap-3 text-xs">
          <span>{translate('voice.call.rate')}</span>
          <input type="range" min={-25} max={50} step={5} value={preferences.rate} className="min-w-0 flex-1 accent-[var(--primary)]"
            onChange={event => changeVoice({ ...preferences, rate: event.currentTarget.valueAsNumber })} />
          <span className="w-10 text-right tabular-nums text-[var(--text-secondary)]" aria-hidden>{((100 + preferences.rate) / 100).toFixed(2)}×</span>
        </label>
        {notice && <div className="pb-1 text-xs text-[var(--text-secondary)]" role="status">{translate(`voice.call.${notice}`)}</div>}
        <div className="flex min-h-9 items-center justify-between gap-2 border-t border-[var(--border)] pt-1">
          <span id={`${settingsId}-greet`} className="text-xs">{translate('voice.call.greetOnConnect')}</span>
          <Switch checked={greetOnConnect} aria-labelledby={`${settingsId}-greet`} onCheckedChange={checked => {
            updateCallSettings({ greetOnConnect: checked })
            setGreetOnConnect(checked)
          }} />
        </div>
        <RealtimePromptButton key={mode ?? 'single'} mode={mode ?? 'single'} />
      </div>}
    </section>
  )
}
