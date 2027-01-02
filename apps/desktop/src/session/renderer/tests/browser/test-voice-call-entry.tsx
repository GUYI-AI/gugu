import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { useState, type ComponentProps } from 'react'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { VoiceCallEntry, type ComposerCall } from '@renderer/features/sessions/voice-call/voice-call-control'

export function TestVoiceCallEntry(props: Omit<ComponentProps<typeof VoiceCallEntry>, 'onAction'>) {
  const [action, setAction] = useState<ComposerCall | null>(null)
  return <>
    <VoiceCallEntry {...props} onAction={setAction} />
    <SessionLocalizationProvider><ChatComposer voiceCall={action} canSubmit={false} onSubmit={() => {}} /></SessionLocalizationProvider>
  </>
}
