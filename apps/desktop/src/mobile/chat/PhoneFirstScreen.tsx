import type { ReactNode } from 'react'
import { observer } from 'mobx-react-lite'
import { useAuth } from '@/store/auth'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { FIRST_SCREEN_EXAMPLES, type FirstScreenExample } from '@renderer/features/sessions/first-screen/examples'
import { FirstScreenCards } from '@renderer/features/sessions/first-screen/first-screen-cards'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { mobileCreationDraftKey } from '../agent-watch/create-session-draft'
import { usePhoneAgentSwitch } from '../local-agent/usePhoneAgentSwitch'

const CARDS = FIRST_SCREEN_EXAMPLES.map((example) => ({ example }))

/**
 * The phone's empty list for a new account: the first screen's examples. A press puts its words in the New
 * Agent page's box, to start on this phone, and opens that page; the person sends. `usual`: what the list shows while
 * that box holds the person's own words or files.
 */
export const PhoneFirstScreen = observer(function PhoneFirstScreen({ onOpen, usual }: { onOpen: () => void; usual: ReactNode }) {
  const { translate } = useSessionMessages()
  const ownerId = useAuth().user?.id ?? null
  const phone = usePhoneAgentSwitch().deviceId
  const draft = ownerId ? composerDrafts.forKey(mobileCreationDraftKey(ownerId)) : null
  if (!draft || draft.hasOwnInput) return usual
  const open = (example: FirstScreenExample) => {
    const words = translate(example.phonePrompt)
    draft.setHandoff({ hiddenContext: '', sendWhenReady: false, words })
    draft.setPrompt(words)
    draft.setFolderSelection(phone ? { deviceId: phone, folder: null } : undefined)
    onOpen()
  }
  return (
    <section className="gg-phone-first-screen" data-testid="phone-first-screen">
      <h2 className="gg-type-page-title">{translate('firstScreen.exampleTitle')}</h2>
      <FirstScreenCards cards={CARDS} picking={null} onPick={(card) => 'example' in card && open(card.example)} />
    </section>
  )
})
