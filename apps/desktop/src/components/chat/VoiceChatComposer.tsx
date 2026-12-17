import { useCallback, useRef, type ComponentProps } from 'react'
import { ChatComposer, type ComposerVoice, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { useVoiceInput } from '@/lib/voice/use-voice-input'
import type { VoiceAccess } from '@/lib/voice/voice-access'
import { createGatewayVoiceAccess } from '@/lib/voice/voice-models'
import { useCapability } from '@/lib/installationCapabilities'

/** All three hosts retain their existing drafts, send handlers and model controls. */
export function VoiceChatComposer({ createVoiceAccess = createGatewayVoiceAccess, voiceEnabled = true, voiceButton, ...props }: ComponentProps<typeof ChatComposer> & {
  createVoiceAccess?: () => VoiceAccess
  voiceEnabled?: boolean
  voiceButton?: ComposerVoice['button']
}) {
  const latest = useRef(props)
  latest.current = props
  const { editorApiRef } = props
  const editor = useRef<PromptEditorRef | null>(null)
  const voiceOffered = useCapability('platform_models')
  const { voice, finish, active } = useVoiceInput(editor, createVoiceAccess, voiceEnabled && voiceOffered, props.mobile && props.phoneChatActions ? 'caret' : undefined)
  const receive = useCallback((handle: PromptEditorRef | null) => {
    editor.current = handle
    if (typeof editorApiRef === 'function') editorApiRef(handle)
    else if (editorApiRef) editorApiRef.current = handle
  }, [editorApiRef])
  const submitting = useRef(false)
  const send = async (text: string, working = false, chord: 'enter' | 'alternate' = 'enter') => {
    if (submitting.current) return
    submitting.current = true
    try {
      const dictating = active()
      if (dictating && !await finish()) return
      const value = dictating ? editor.current?.getText() ?? text : text
      const host = latest.current
      if (host.disabled || host.canSubmit === false) return
      const submit = (dictating ? host.isWorking : working) ? host.onSubmitWhileWorking : host.onSubmit
      if (!submit) return
      await submit(value, chord)
      if (dictating && host.editorOptions?.clearOnSubmit !== false && editor.current?.getText() === value) editor.current.clear()
    } finally { submitting.current = false }
  }
  return <ChatComposer {...props} editorApiRef={receive}
    editorOptions={{ ...props.editorOptions, ...(voice.recording || voice.busy ? { clearOnSubmit: false } : {}) }}
    onSubmit={text => send(text)} onSubmitWhileWorking={props.onSubmitWhileWorking ? (text, chord) => send(text, true, chord) : undefined}
    voice={voiceOffered ? { ...voice, button: voiceButton, send: () => { void send(editor.current?.getText() ?? '', !!props.isWorking) } } : undefined} />
}
