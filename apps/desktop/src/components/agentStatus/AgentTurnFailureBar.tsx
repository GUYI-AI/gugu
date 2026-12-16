// #2115 普通 ACP 回合失败条：composer 上方浮动条同槽位（RunningTokenBar 的失败态邻居；ChatBottomDock
// 浮在消息列表上，所以卡片用浮层的实底，见 turn-failure-card.css）。「{name} 回复失败：{人话}」+ 重试 + 关闭——重试 = CAS error→pending
// 重排原 deliver 命令（真重投递，❌ 假按钮）。失败来自失败命令行，原因是宿主落的码；没分类的显示命令行里的原始错误。
// 与聊天流共用 TurnFailureCard。

import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { X } from '@/lib/icons'
import { agentFailureIsAccountQuota, agentFailureNeedsModelChoice } from '@gugu/core/shared/agentQuotaReason'
import { TurnFailureCard } from '../chat/TurnFailureCard'
import { type AgentTurnFailure } from '../../lib/agentTurnFailure'
import { rendererLogger } from '../../lib/log'
import { requeueErroredDeviceCommand } from '../../lib/supabase'
import { platform } from '../../platform'
import { useTranslation } from 'react-i18next'
import { isMyAgentInUse, useContact } from '../../hooks/useContact'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { useDevicesStore } from '../../store/devicesContext'
import { hasProfile } from '@gugu/core/shared/types/contacts'
import { agentMachine } from './agentMachine'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { contactOf } from '../../store/sharedGroupAgents'
import { AgentSettingsModal } from '../agentsettings/AgentSettingsModal'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { useStoredAgentTurnFailure } from '../../hooks/useStoredAgentTurnFailure'
import type { StoredFailureScope } from '../../lib/storedAgentTurnFailures'
import { readShellSlots } from '../../lib/shellSlots'
import { AGENT_FAILURE_SLOT_PREFIX } from '../AgentFailureSlot'
import { Avatar } from '../Avatar'
import type { MemberProfileCardModel } from '../MemberProfileCard'

type AgentTurnFailureSlotProps = {
  chatId: string | null
  profiles: Record<string, { displayName?: string | null; avatar?: string | null; membership?: MemberProfileCardModel['membership'] } | undefined>
}

// ChatAreaPanel 受 CI god-file 守卫；跨 runtime 的会话状态在这个单一挂载点组合。
// 起任务 / 恢复失败的横幅在说这次失败时,回合失败条不再说一遍(#7103);横幅收掉后失败还在,它照常出现、照常能重投递。
export function AgentConversationNoticeSlot({
  sessionpageNotices,
  failureExplained,
  ...failureProps
}: AgentTurnFailureSlotProps & { sessionpageNotices: ReactNode; failureExplained: boolean }) {
  return (
    <>
      {sessionpageNotices}
      {failureExplained ? null : <AgentTurnFailureSlot {...failureProps} />}
    </>
  )
}

function AgentTurnFailureSlot({ chatId, profiles }: AgentTurnFailureSlotProps) {
  return chatId ? <AgentFailureNotice scope={{ chatId }} profiles={profiles} /> : null
}

/**
 * Every task page's failure slot (AgentFailureSlot) gets the bar of its agent, over every chat: the failure a chat's composer
 * shows is shown where the person is working with that agent too, from the same command rows.
 */
export function AgentFailureSlotHost() {
  const slots = readShellSlots()
  const entries = useSyncExternalStore((listener) => slots?.subscribeSlots(listener) ?? (() => undefined), () => slots?.getSlots() ?? NO_SLOTS)
  return <>{[...entries].flatMap(([key, element]) => key.startsWith(AGENT_FAILURE_SLOT_PREFIX)
    ? [createPortal(<AgentPageFailureNotice agentId={key.slice(AGENT_FAILURE_SLOT_PREFIX.length)} />, element, key)] : [])}</>
}
function AgentPageFailureNotice({ agentId }: { agentId: string }) {
  const contact = useContact(agentId)
  if (!contact) return null
  return <AgentFailureNotice scope="any-chat" profiles={{ [contact.id]: { displayName: contact.alias?.trim() || contact.display_name, avatar: contact.avatar ?? null } }} />
}
const NO_SLOTS: ReadonlyMap<string, HTMLElement> = new Map()

function AgentFailureNotice({ scope, profiles }: { scope: StoredFailureScope; profiles: AgentTurnFailureSlotProps['profiles'] }) {
  const { t } = useTranslation('messaging')
  const me = useAuth().user?.id ?? null
  const { identitiesById, profilesById } = useChatStore('identitiesById', 'profilesById')
  const { devices } = useDevicesStore()
  const mine = (id: string) => isMyAgentInUse(identitiesById[id], profilesById[id], me)
  const stored = useStoredAgentTurnFailure(scope, Object.keys(profiles).filter((id) => profiles[id] && profiles[id].membership !== 'former' && mine(id)))
  const failure = stored.failure
  const [modelOpen, setModelOpen] = useState(false)
  const displayName = failure ? profiles[failure.agentUserId]?.displayName ?? t('agent.fallbackName') : ''
  // 个人助理的 agent 设置只剩形象:它的模型在 App 资料页,换模型直接开到那一屏。
  if (!failure) return null
  const profile = profiles[failure.agentUserId]
  const contact = mine(failure.agentUserId) ? contactOf(identitiesById[failure.agentUserId]!, profilesById[failure.agentUserId], undefined, me) : undefined
  const dismiss = () => stored.dismiss(failure.commandId)
  const openModel = !contact ? undefined : () => setModelOpen(true)
  // An account's limit is lifted by switching accounts, and accounts belong to the machine the agent runs on: the
  // status opens that machine's Settings › Models and names it, never this computer's.
  const accountQuota = agentFailureIsAccountQuota(failure.reason)
  // The profile says where the agent runs; until it is read there is no machine to name or open.
  const runsOn = contact && hasProfile(contact) && contact.device_id ? agentMachine(contact.device_id, devices) : null
  const openAccounts = runsOn ? () => openShellSettings('model', undefined, runsOn.machine) : undefined
  return (
    <>
    {agentFailureNeedsModelChoice(failure.reason) ? (
      <AgentQuotaStatus
        agentId={failure.agentUserId}
        displayName={displayName}
        avatar={profile?.avatar ?? null}
        state={t(`agent.turnFailure.state.${failure.reason}`)}
        action={accountQuota ? runsOn?.name ? t('agent.turnFailure.switchAccountOn', { machine: runsOn.name }) : t('agent.turnFailure.switchAccount') : null}
        onOpenModel={accountQuota ? openAccounts : openModel}
        onDismiss={dismiss}
      />
    ) : (
      <AgentTurnFailureBar
        failure={failure}
        displayName={displayName}
        avatar={profile?.avatar ?? null}
        onDismiss={dismiss}
        onOpenModel={openModel}
      />
    )}
    {modelOpen && contact ? <AgentSettingsModal agent={contact} initialTab="aimodel" onClose={() => setModelOpen(false)} /> : null}
    </>
  )
}

// #7685 额度/模型类失败 = agent 的状态，不是一条通知：和运行条同一排、同一种 token 形状（头像 + 名 + 状态词），
// 不流光；点状态去切模型（账号额度：去 agent 所在那台机器切换账号，`action` 说在哪台），关闭沿用同一命令版本的
// dismissal。下一次投递成功，它也会自然消失。
export function AgentQuotaStatus({ agentId, displayName: name, avatar, state, action, onOpenModel, onDismiss }: {
  agentId: string
  displayName: string
  avatar: string | null
  state: string
  action?: string | null
  onOpenModel?: () => void
  onDismiss?: () => void
}) {
  const { t } = useTranslation('messaging')
  const identity = useAvatarIdentity(agentId)
  const displayName = useShownAgentName({ name, createdAt: identity?.created_at ?? undefined })
  return (
    <div data-testid="agent-quota-status" className="aqs-bar">
      <style>{QUOTA_STYLE}</style>
      {/* 与 InlineAction 同一做法：ghost Button 去掉控件高与底色，读起来就是运行条里的一个 token。 */}
      <Button
        variant="ghost"
        className="aqs-tok h-auto min-h-0 max-[719px]:min-h-0 border-0 p-0 gap-[7px] font-[inherit] text-[length:inherit] leading-[inherit] text-[var(--muted-fg)] [&:hover:not([data-disabled])]:bg-transparent"
        disabled={!onOpenModel}
        onClick={onOpenModel}
        aria-label={action ? t('agent.turnFailure.stateWithAction', { name: displayName, state, action }) : t('agent.turnFailure.stateAction', { name: displayName, state })}
      >
        <Avatar name={displayName} avatarUrl={avatar} seed={agentId} size="xs" isAgent />
        <span className="aqs-nm">{displayName}</span>
        <span className="aqs-state">{state}</span>
        {action ? <span className="aqs-act" data-testid="agent-quota-action">{action}</span> : null}
      </Button>
      {onDismiss ? <IconButton size="sm" onClick={onDismiss} aria-label={t('common.close')} data-testid="agent-quota-dismiss"><X size={14} aria-hidden /></IconButton> : null}
    </div>
  )
}

// 几何与运行条 `.rtb-bar/.rtb-tok` 一致（同一排、同一刻度）；状态词用 --warn，不流光。
// #907 窄窗里长名字只让 `.aqs-nm` 省略收缩，状态词与关闭钮的既有宽度不动。
const QUOTA_STYLE = `
.aqs-bar{display:flex;align-items:center;gap:16px;padding:4px 14px 2px 24px;font-size:var(--font-caption);color:var(--muted-fg);white-space:nowrap;flex-shrink:0}
.aqs-tok{min-width:0}
.aqs-tok:not([data-disabled]):hover .aqs-state{text-decoration:underline;text-underline-offset:2px}
.aqs-tok[data-disabled]{opacity:1;cursor:default}
.aqs-nm{color:var(--muted-fg);min-width:0;overflow:hidden;text-overflow:ellipsis}
.aqs-state{color:var(--warn-fg);font-weight:500;flex-shrink:0}
.aqs-act{color:var(--muted-fg);flex-shrink:0}
.aqs-tok:not([data-disabled]):hover .aqs-act{text-decoration:underline;text-underline-offset:2px}
`

const turnFailureLog = rendererLogger('agent/turn-failure')

export function AgentTurnFailureBar({
  failure,
  displayName,
  avatar,
  onDismiss,
  onOpenModel,
}: {
  failure: AgentTurnFailure
  /** 由调用方（ChatAreaPanel）从成员档案解析；解析不到时传兜底名。 */
  displayName: string
  avatar: string | null
  onDismiss: () => void
  onOpenModel?: () => void
}) {
  const [retrying, setRetrying] = useState(false)

  const handleRetry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      const won = await requeueErroredDeviceCommand(failure.commandId)
      if (!won) {
        // 命令已不在 error 态（被别处重排/清理）→ 本条失败条过时，收起即可，不盲改。
        console.warn(`[agent-turn] retry skipped: command ${failure.commandId} is no longer in error state`)
        onDismiss()
        return
      }
      // 重排是一次 UPDATE,库那侧不会为它发 `command_created` 广播(只挂在 INSERT 上)⇒ 由这里告诉本机的设备 runtime
      // 当场去取;不说这一声,这个按钮就要等下一个对账节拍(30 s)才见效 —— 点了没反应的按钮(#5906)。
      try {
        platform.notifyDeviceCommandsChanged?.()
      } catch (notifyErr) {
        // 重排已经成功了,❌ 不能落进下面那个「重排失败」的分支(失败条留着、再点一次只会 CAS 落空)。
        // 没叫醒宿主的后果只是慢:这条命令在下一个对账节拍被取走。
        turnFailureLog.error(
          { commandId: failure.commandId, err: String(notifyErr) },
          'requeued the command but could not notify the device runtime',
        )
      }
      // 重排成功即收起失败条。❌ 不在这里点亮「运行中」:重排只说明命令回到队列,不说明 agent 开跑;
      // 真开跑由宿主宣布,那条转变会自己把状态点变红。若这轮再失败,命令再落 error,广播叫这一槽重读。
      onDismiss()
    } catch (err) {
      // fail loud：重排本身失败（网络/RLS）→ 保留失败条可再点，原因进 console。
      console.error(`[agent-turn] retry requeue failed for ${failure.commandId}:`, err)
      setRetrying(false)
    }
  }

  return (
    <div data-testid="agent-turn-failure" data-chat-composer-notice="" style={{ flexShrink: 0 }}>
      <TurnFailureCard reason={failure.reason} detail={failure.detail} placement="composer"
        agentId={failure.agentUserId} displayName={displayName} avatar={avatar}
        createdAt={new Date(failure.at).toISOString()} onDismiss={onDismiss} onOpenSettings={onOpenModel}
        onRetry={() => void handleRetry()} retrying={retrying} />
    </div>
  )
}
