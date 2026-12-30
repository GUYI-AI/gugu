import { useId, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, DropdownMenuRadioItem } from '@/components/ui/Menu'
import { Switch } from '@/components/ui/Switch'
import { Hint } from '@/components/ui/Tooltip'
import { Check, ChevronDown, Settings } from '@/lib/icons'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { Dialog, DialogContent, DialogContentArea, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog'
import type { VoiceCallPreferences } from '../../../../../../shared/agent-voice-call'
import { readCallDefaults, readCallSettings, saveCallDefaults, updateCallSettings, type CallMode } from './call-settings'
import { RealtimePromptButton } from './realtime-prompt-button'

/** The call bar's way to the call settings. The voice, the rate and an ordinary call's prompt reach the call in progress. */
export function CallSettingsButton({ account, canUseRealtime, disabled, className }: {
  account: string
  canUseRealtime: boolean
  disabled: boolean
  className: string
}) {
  const { translate } = useSessionMessages()
  const [open, setOpen] = useState(false)
  const label = translate('voice.call.settings')
  return <>
    <Hint label={label} side="bottom"><Button type="button" size="icon" variant="ghost" className={`text-[var(--fg)] ${className}`}
      aria-label={label} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}><Settings size={18} /></Button></Hint>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>{label}</DialogTitle></DialogHeader>
        <DialogContentArea>
          <CallSettings account={account} canUseRealtime={canUseRealtime} />
        </DialogContentArea>
      </DialogContent>
    </Dialog>
  </>
}

const voices = ['default', 'xiaohe', 'vivi', 'yunzhou', 'xiaotian'] as const

function CallModeOptions({ mode, onMode, label }: {
  mode: CallMode
  onMode: (value: CallMode) => void
  label: string
}) {
  const { translate } = useSessionMessages()
  return <div role="radiogroup" aria-label={label} className="grid gap-2">
    {(['single', 'dual'] as const).map(value => (
      <Button key={value} type="button" variant="option" size="option" role="radio"
        aria-checked={mode === value} tabIndex={mode === value ? 0 : -1}
        onClick={() => onMode(value)} onKeyDown={event => {
          if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
          event.preventDefault()
          const button = event.currentTarget
          const other = value === 'single' ? button.nextElementSibling : button.previousElementSibling
          if (other instanceof HTMLButtonElement) { other.focus(); other.click() }
        }}>
        <span className="flex flex-col gap-1">
          <span>{translate(`voice.call.mode.${value}`)}</span>
          <span className="whitespace-nowrap text-xs font-normal text-[var(--text-secondary)]">{translate(`voice.call.modeHint.${value}`)}</span>
        </span>
        {mode === value && <Check className="ml-auto shrink-0" size={18} aria-hidden />}
      </Button>
    ))}
  </div>
}

function CallSettings({ account, canUseRealtime }: { account: string; canUseRealtime: boolean }) {
  const { translate } = useSessionMessages()
  const id = useId()
  const [mode, setMode] = useState<CallMode>(() => readCallDefaults(account).mode ?? 'single')
  const [preferences, setPreferences] = useState(() => readCallDefaults(account).preferences)
  const [greetOnConnect, setGreetOnConnect] = useState(() => readCallSettings().greetOnConnect)
  const voiceName = translate(`voice.call.${preferences.speaker}`)
  const change = (patch: Partial<VoiceCallPreferences>) => setPreferences(saveCallDefaults(account, { preferences: { ...preferences, ...patch } }).preferences)
  return <div className="text-sm">
    {canUseRealtime && <CallModeOptions label={translate('voice.call.modeLabel')} mode={mode} onMode={next => {
      saveCallDefaults(account, { mode: next })
      setMode(next)
    }} />}
    <div className="flex min-h-9 items-center justify-between gap-2">
      <span>{translate('voice.call.speaker')}</span>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger render={<Button type="button" size="sm" variant="ghost" className="min-w-0 px-2"
          aria-label={`${translate('voice.call.speaker')} ${voiceName}`}>
          <span className="truncate">{voiceName}</span><ChevronDown className="size-3.5 text-[var(--text-secondary)]" aria-hidden />
        </Button>} />
        <DropdownMenu.Content align="end">
          <DropdownMenu.RadioGroup value={preferences.speaker} onValueChange={speaker => change({ speaker })}>
            {voices.map(speaker => <DropdownMenuRadioItem key={speaker} value={speaker}>{translate(`voice.call.${speaker}`)}</DropdownMenuRadioItem>)}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
    <label className="flex min-h-9 items-center gap-3">
      <span>{translate('voice.call.rate')}</span>
      <input type="range" min={-25} max={50} step={5} value={preferences.rate} className="min-w-0 flex-1 accent-[var(--primary)]"
        onChange={event => change({ rate: event.currentTarget.valueAsNumber })} />
      <span className="w-10 text-right tabular-nums text-[var(--text-secondary)]" aria-hidden>{((100 + preferences.rate) / 100).toFixed(2)}×</span>
    </label>
    <div className="flex min-h-9 items-center justify-between gap-2">
      <span id={`${id}-greet`}>{translate('voice.call.greetOnConnect')}</span>
      <Switch checked={greetOnConnect} aria-labelledby={`${id}-greet`} onCheckedChange={checked => {
        updateCallSettings({ greetOnConnect: checked })
        setGreetOnConnect(checked)
      }} />
    </div>
    <RealtimePromptButton key={mode} mode={mode} />
  </div>
}
