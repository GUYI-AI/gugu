import { useTranslation } from 'react-i18next'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { showModal } from '@renderer/lib/modal/modal-provider'
import { useMobileShell } from '../../hooks/useMobileShell'
import { SettingsPageFrame, SettingsPageHead } from '../chat/groupSettingsUi'
import { AgentInstructionsPane } from './AgentInstructionsPane'
import { instructionsBack, instructionsDirty, useInstructionsHeading } from './instructionsNav'

/**
 * The agent's 「指令」 as a page over its details. Back goes from an open file to the instructions first, and asks before
 * it drops text that was not saved.
 */
export function AgentInstructionsPage({ agent, onBack }: { agent: ContactWithProfile; onBack: () => void }) {
  const { t } = useTranslation('agents')
  const mobile = useMobileShell()
  const heading = useInstructionsHeading()
  const back = () => {
    if (instructionsBack.current?.()) return
    const leave = () => { instructionsDirty.current = false; onBack() }
    if (instructionsDirty.current) showModal('confirmActionModal', { title: t('settings.instructions.discardTitle'),
      confirmLabel: t('settings.instructions.discard'), variant: 'destructive', onSuccess: leave, onClose: () => {} })
    else leave()
  }
  return (
    <SettingsPageFrame page="instructions">
      <SettingsPageHead title={mobile && heading ? heading : t('settings.instructions.title')} onBack={back} mobile={mobile} />
      {/* The pane's own margins are those of this padding (AgentInstructionsPane.css). */}
      <div className={mobile ? 'min-h-0 flex-1 px-4 pt-5 pb-[max(24px,env(safe-area-inset-bottom))]' : 'flex min-h-0 flex-1 flex-col px-7 py-6'}>
        <AgentInstructionsPane key={agent.id} agent={agent} titled={false} />
      </div>
    </SettingsPageFrame>
  )
}
