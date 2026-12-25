import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { hasProfile, type ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { copyAgentId } from '@renderer/features/sessions/copy-session-id'
import { Archive, ChevronRight, Copy, Ellipsis, Pause, Pencil, Play } from '@/lib/icons'
import { useAgentDisplayStatus } from '../../hooks/useAgentDisplayStatus'
import { useAgentHeaderStatus } from '../../hooks/useAgentHeaderStatusText'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useMyAgent } from '../../hooks/useContact'
import { useAgentDetails, type AgentDetails } from '../../lib/agentDetailsBridge'
import { personProfile } from '../../lib/contactsReplicas'
import { retryOf, useReplica } from '../../lib/replica'
import { useChatStoreSelect } from '../../store/chatContext'
import { SettingsPageFrame, SettingsPageHead } from '../chat/groupSettingsUi'
import { settingsMobileBodyStyle } from '../chat/groupSettingsStyles'
import { useGroupWebhooks } from '../chat/useGroupWebhooks'
import { InlineNameInput } from '../ui/InlineNameInput'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem, MenuSeparator } from '../ui/Menu'
import { ReadFailed } from '../ui/ReadFailed'
import { Sheet } from '../ui/Sheet'
import { Switch } from '../ui/Switch'
import { Unknown } from '../ui/Unknown'
import { AgentGroupsPage } from './AgentGroupsPage'
import { AgentAvatarButton, AgentBio } from './AgentIdentity'
import { AgentInstructionsPage } from './AgentInstructionsPage'
import { instructionsBack, instructionsDirty } from './instructionsNav'
import { AgentWebhookPane } from './AgentWebhookPane'

export type AgentDetailsSheetPage = 'instructions' | 'groups' | 'webhooks'

/**
 * My agent's 详情 on its own: a full page on a phone, a dialog on desktop when the agent has no conversation to draw it
 * beside. 指令 / 所在的群 / Webhook open as pages of their own over it.
 */
export function AgentDetailsSheet({ agentId, onClose }: { agentId: string; onClose: () => void }) {
  const { t } = useTranslation('agents')
  const [page, setPage] = useState<AgentDetailsSheetPage | null>(null)
  const mobile = useMobileShell()
  const details = useAgentDetails(agentId)
  const { agent, reading } = useMyAgent(agentId)
  const held = agent && hasProfile(agent) ? agent : undefined
  const unread = useReplica(personProfile, held ? null : [agentId])
  const back = () => setPage(null)
  const removed = useAgentDisplayStatus(agentId).presence.payload?.accountStatus === 'removed'
  useEffect(() => { if (removed) onClose() }, [removed, onClose])
  return (
    <Sheet fullScreenMobile focusFrame onClose={onClose} testId="agent-details-sheet" ariaLabel={t('details.title')}
      {...(!mobile && { desktopHeight: '640px', desktopMaxHeight: 'calc(100dvh - 64px)', zIndex: 'var(--z-settings)' })}
      onEscape={() => {
        if (page === 'instructions' && instructionsBack.current?.()) return true
        if (!page || instructionsDirty.current) return false
        back()
        return true
      }}>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {!held || !details ? (
          <>
            <SettingsPageHead title={t('details.title')} onClose={onClose} mobile={mobile} />
            <div className="p-5">{unread.state === 'error' || reading.state === 'error'
              ? <ReadFailed kind="block" message={t('settings.profileUnread')} onRetry={retryOf(unread)} />
              : <Unknown className="w-48" />}</div>
          </>
        ) : page === 'instructions' ? <AgentInstructionsPage agent={held} onBack={back} />
          : page === 'groups' ? <AgentGroupsPage agent={held} onBack={back} onOpened={onClose} />
            : page === 'webhooks' ? <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4"><AgentWebhookPane agent={held} onBack={back} /></div>
              : <DetailsRoot agent={held} details={details} mobile={mobile} onPage={setPage} onClose={onClose} />}
      </div>
    </Sheet>
  )
}

function DetailsRoot({ agent, details, mobile, onPage, onClose }: {
  agent: ContactWithProfile; details: AgentDetails; mobile: boolean; onPage: (page: AgentDetailsSheetPage) => void; onClose: () => void
}) {
  const { t } = useTranslation('agents')
  const { t: messaging } = useTranslation('messaging')
  const status = useAgentHeaderStatus(agent.id)
  const [naming, setNaming] = useState(false)
  const menu = (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<IconButton size="lg" shape="pill" aria-label={t('details.more')} data-phone-header-round="" data-testid="agent-details-more">
        <Ellipsis size={20} />
      </IconButton>} />
      <DropdownMenu.Content align="end">
        <MenuItem icon={details.paused ? <Play size={16} /> : <Pause size={16} />} data-testid="agent-details-pause" onClick={details.setPaused}>
          {t(details.paused ? 'details.resume' : 'settings.profile.pause')}
        </MenuItem>
        <MenuItem icon={<Copy size={16} />} data-testid="agent-details-copy-id" onClick={() => void copyAgentId(agent.id)}>{t('details.copyAgentId')}</MenuItem>
        <MenuSeparator />
        <MenuItem icon={<Archive size={16} />} danger data-testid="agent-details-archive"
          onClick={() => void details.archive().then((archived) => { if (archived) onClose() })}>{t('settings.profile.deleteAgent')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
  return (
    <SettingsPageFrame page="main">
      <SettingsPageHead title={t('details.title')} onClose={onClose} mobile={mobile} action={menu} />
      <div style={settingsMobileBodyStyle} data-testid="agent-details">
        <div className="flex flex-col items-center gap-[6px] pb-5">
          <AgentAvatarButton agentId={agent.id} name={details.name} avatar={details.avatar} size={72} onPick={details.changePicture} />
          {naming
            ? <InlineNameInput name={details.name} onCommit={details.rename} onClose={() => setNaming(false)} testId="agent-details-name-input" className="w-full text-center text-[length:var(--font-title)] font-semibold leading-7" />
            : <button type="button" data-testid="agent-details-name" onClick={() => setNaming(true)} className="flex max-w-full min-w-0 items-center gap-[6px] text-[length:var(--font-title)] font-semibold leading-7">
                <span className="line-clamp-2 min-w-0 text-center">{details.name}</span><Pencil size={14} aria-hidden="true" className="shrink-0 text-[var(--faint-fg)]" />
              </button>}
          <AgentBio bio={details.bio} onSave={details.saveBio} className="!text-[length:var(--font-body)]" />
          <div className="text-center text-[length:var(--font-caption)] leading-4 text-[var(--muted-fg)]" data-testid="agent-details-status">
            {details.paused ? <div>{t('details.pausedNote')}</div> : null}
            {status.text}
          </div>
        </div>
        <PageRow testId="agent-details-instructions" label={t('settings.instructions.title')} onClick={() => onPage('instructions')} />
        <PageRow testId="agent-details-groups" label={t('details.groups.title')} disabled={details.groups === 0} onClick={() => onPage('groups')}
          end={typeof details.groups !== 'number' ? undefined : details.groups ? t('details.groups.count', { count: details.groups }) : t('details.groups.none')} />
        <PageRow testId="agent-details-webhooks" label={messaging('group.webhooks.title')} onClick={() => onPage('webhooks')} end={<WebhookCount agentId={agent.id} />} />
        <label className="mt-4 flex min-h-12 items-center gap-3 text-[length:var(--font-body)] font-medium">
          {t('settings.profile.failureAutoReply')}
          <span className="ms-auto flex">
            <Switch checked={details.autoReply === true} disabled={details.autoReply === undefined} onCheckedChange={details.setAutoReply}
              aria-label={t('settings.profile.failureAutoReply')} data-testid="agent-details-auto-reply" />
          </span>
        </label>
      </div>
    </SettingsPageFrame>
  )
}

function PageRow({ label, end, disabled, onClick, testId }: { label: string; end?: ReactNode; disabled?: boolean; onClick: () => void; testId: string }) {
  return (
    <button type="button" data-testid={testId} disabled={disabled} onClick={onClick}
      className="flex min-h-12 w-full items-center gap-3 text-start text-[length:var(--font-body)] font-medium">
      {label}
      <span className="ms-auto flex items-center gap-[6px] text-[length:var(--font-caption)] font-normal text-[var(--muted-fg)]">
        {end}{disabled ? null : <ChevronRight size={16} aria-hidden="true" className="-me-[5px] shrink-0" />}
      </span>
    </button>
  )
}

/** How many webhooks its private chat has; nothing where there is no private chat yet (opening the page makes one). */
function WebhookCount({ agentId }: { agentId: string }) {
  const chatId = useChatStoreSelect((store) => store.chats.find((chat) => chat.kind === 'dm' && chat.peer_user_id === agentId)?.id)
  return chatId ? <HookCount chatId={chatId} /> : null
}

function HookCount({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  const count = useGroupWebhooks(chatId).hooks?.length
  return count === undefined ? null : <>{count ? t('group.webhooks.navCount', { count }) : t('group.webhooks.navNone')}</>
}
