import type { ReactNode } from 'react'
import { observer } from 'mobx-react-lite'
import { Button } from '@base-ui/react/button'
import { useAuth } from '@/store/auth'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { FIRST_SCREEN_EXAMPLES, type FirstScreenExample } from '@renderer/features/sessions/first-screen/examples'
import { FirstScreenSurvey } from '@renderer/features/sessions/first-screen/first-screen-survey'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { EXAMPLE_FILES } from '@shared/core/app/example-files'
import { mobileCreationDraftKey } from '../agent-watch/create-session-draft'
import { usePhoneAgentRetirement } from '@/lib/devices/phoneAgentsOffered'
import { usePhoneAgentSwitch } from '../local-agent/usePhoneAgentSwitch'
import './phone-first-screen.css'

function ExampleIcon({ example }: { example: FirstScreenExample }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d={example.icon} /></svg>
  )
}

/**
 * The phone's empty list for a new account: the examples, each under a picture of what it makes. A press puts its words and its data in the New
 * Agent page's box, to start on this phone, and opens that page; the person sends. `usual`: what the list shows while
 * that box holds the person's own words or files.
 */
export const PhoneFirstScreen = observer(function PhoneFirstScreen({ onOpen, usual }: { onOpen: () => void; usual: ReactNode }) {
  const { locale, translate } = useSessionMessages()
  const ownerId = useAuth().user?.id ?? null
  const phone = usePhoneAgentSwitch().deviceId
  const retiring = !!usePhoneAgentRetirement()
  const draft = ownerId ? composerDrafts.forKey(mobileCreationDraftKey(ownerId)) : null
  // The examples start on this phone: they guide nobody there once phone agents are retiring.
  if (retiring || !draft || draft.hasOwnInput) return usual
  const open = (example: FirstScreenExample) => {
    const words = translate(example.phonePrompt)
    const files = Object.entries(EXAMPLE_FILES[locale][example.id]).map(([name, content]) => new File([content], name, { type: 'text/csv' }))
    draft.setHandoff({ words, files })
    draft.setPrompt(words)
    draft.setPending(files.map((file) => ({ file, chip: { id: crypto.randomUUID(), name: file.name, kind: 'file' } })))
    draft.setFolderSelection(phone ? { deviceId: phone, folder: null } : undefined)
    onOpen()
  }
  return (
    <section className="gg-phone-first-screen" data-testid="phone-first-screen">
      <h2 className="m-0 text-[length:var(--font-heading)] leading-[var(--lh-heading)] font-semibold text-[var(--fg)]">{translate('firstScreen.exampleTitle')}</h2>
      <div className="gg-phone-first-screen-cards">
        {FIRST_SCREEN_EXAMPLES.map((example) => (
          <Button key={example.id} type="button" className="gg-phone-first-screen-card" onClick={() => open(example)}>
            <span className="gg-phone-first-screen-picture"><img alt="" src={example.picture[locale]} /></span>
            <span className="gg-phone-first-screen-line">
              <ExampleIcon example={example} />
              <span className="gg-phone-first-screen-name">{translate(example.name)}</span>
            </span>
          </Button>
        ))}
      </div>
      <div className="mt-3 flex justify-center"><FirstScreenSurvey /></div>
    </section>
  )
})
