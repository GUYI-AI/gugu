import { useRef, useState } from 'react'
import { ChevronRight } from '@/lib/icons'
import { Button } from '@/components/ui/Button'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { Dialog, DialogContent, DialogContentArea, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog'
import { Textarea } from '@renderer/lib/ui/textarea'
import { defaultRealtimeVoicePrompt, defaultSingleVoicePrompt, realtimeVoicePromptMaxLength } from '../../../../../../shared/agent-voice-call'
import { readCallSettings, updateCallSettings } from './call-settings'

export function RealtimePromptButton({ mode }: { mode: 'single' | 'dual' }) {
  const { translate } = useSessionMessages()
  const trigger = useRef<HTMLButtonElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [open, setOpen] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [draft, setDraft] = useState<string | null>(null)
  const label = translate(mode === 'dual' ? 'voice.call.realtimePrompt' : 'voice.call.singlePrompt')
  const key = mode === 'dual' ? 'prompt' : 'singlePrompt'
  const defaultPrompt = mode === 'dual' ? defaultRealtimeVoicePrompt : defaultSingleVoicePrompt

  const edit = (value: string) => {
    setDraft(value)
    requestAnimationFrame(() => editor.current?.focus())
  }

  return <>
    <Button type="button" size="sm" variant="ghost" className="w-full justify-between px-0 text-xs" ref={trigger} aria-haspopup="dialog" aria-expanded={open} onClick={() => {
      setPrompt(readCallSettings()[key])
      setDraft(null)
      setOpen(true)
    }}>{label}<ChevronRight className="size-3.5 text-[var(--text-secondary)]" aria-hidden /></Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent finalFocus={trigger}>
        <DialogHeader><DialogTitle>{label}</DialogTitle></DialogHeader>
        <DialogContentArea>
          {draft === null
            ? <div className="whitespace-pre-wrap break-words leading-relaxed">{prompt}</div>
            : <Textarea ref={editor} aria-label={label} value={draft} maxLength={realtimeVoicePromptMaxLength}
              className="min-h-44 max-h-[45dvh] resize-y overflow-y-auto" onChange={event => setDraft(event.currentTarget.value)} />}
        </DialogContentArea>
        <DialogFooter className="flex-row flex-wrap items-center justify-end">
          <Button type="button" size="sm" variant="ghost" className="mr-auto" disabled={(draft ?? prompt) === defaultPrompt}
            onClick={() => edit(defaultPrompt)}>{translate('voice.call.resetPrompt')}</Button>
          {draft === null
            ? <Button type="button" size="sm" variant="secondary" onClick={() => edit(prompt)}>{translate('voice.call.editPrompt')}</Button>
            : <>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>{translate('common.cancel')}</Button>
              <Button type="button" size="sm" variant="primary" disabled={!draft.trim()} onClick={() => {
                updateCallSettings({ [key]: draft.trim() })
                setOpen(false)
              }}>{translate('common.save')}</Button>
            </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
