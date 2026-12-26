import { useTranslation } from 'react-i18next'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { useMobileShell } from '../../hooks/useMobileShell'
import { SettingsPageFrame, SettingsPageHead } from '../chat/groupSettingsUi'
import { AgentInstructionsPane } from './AgentInstructionsPane'
import { useInstructionsHeading, whenLeft, type InstructionsNav } from './instructionsNav'

/**
 * The agent's 「指令」 as a page over its details. Back goes from an open file to the instructions first, and asks before
 * it drops text that was not saved. `nav` is the page's own, held by whoever can also close what it is drawn in.
 */
export function AgentInstructionsPage({ agent, nav, onBack }: { agent: ContactWithProfile; nav: InstructionsNav; onBack: () => void }) {
  const { t } = useTranslation('agents')
  const mobile = useMobileShell()
  const heading = useInstructionsHeading(nav)
  const back = () => { if (!nav.back.current?.()) whenLeft(nav.mayLeave(t), onBack) }
  return (
    <SettingsPageFrame page="instructions">
      <SettingsPageHead title={mobile && heading ? heading : t('settings.instructions.title')} onBack={back} mobile={mobile} />
      {/* The pane's own margins are those of this padding (AgentInstructionsPane.css). */}
      <div className={mobile ? 'min-h-0 flex-1 px-4 pt-5 pb-[max(24px,env(safe-area-inset-bottom))]' : 'flex min-h-0 flex-1 flex-col px-7 py-6'}>
        <AgentInstructionsPane key={agent.id} agent={agent} nav={nav} titled={false} />
      </div>
    </SettingsPageFrame>
  )
}
