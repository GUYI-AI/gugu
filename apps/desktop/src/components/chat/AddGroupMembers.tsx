import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { groupPanelError } from './groupPanelError'
import { useMobileShell } from '@/hooks/useMobileShell'
import './phone-details.css'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GroupChatSettings, GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { chatService } from '../../lib/chat'
import { currentGroupAdmin } from '../../lib/groupAdmin'
import { groupJoinError } from '../../lib/groupAgentJoinService'
import { myAgentJoinRequests } from '../../lib/agentJoinRequests'
import { useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { MEMBER_PICKER_SHEET, MemberPicker } from '../member-picker/MemberPicker'
import { Sheet } from '../ui/Sheet'
import { GroupInviteActions, GroupInviteCode } from './GroupInviteShare'
import { groupInviteLinkFor } from '../../lib/groupInviteShareUrl'
import { groupBotPollLine } from '../../lib/groups/groupBots'
import { useGroupBots } from './useGroupBots'

const reasonOf = (error: unknown) => String((error as Error)?.message ?? error)

// 群里「添加成员」= 与新建群聊同一个选择器;已在群里的勾着、不能取消。人与 Agent 走同一个 inviteGroupMember:
// 关系内的直接加入,其余发邀请,需审批的群里 Agent 落一条待审请求。成功的从候选里变成「已在群里」,失败的留在已选里重试。
export function AddGroupMembers({ chatId, snapshot, settings, canInviteHumans, humanDeniedHint, initialSelectedIds, onClose, onReload }: {
  chatId: string
  snapshot: GroupCollabSnapshot
  /** 有了才画群的邀请链接 / 二维码(groupInviteLinkFor 判定)。 */
  settings: GroupChatSettings | null
  canInviteHumans: boolean
  /** 不能邀请人类时那一页说的话;不给 = 权限不够那一句。 */
  humanDeniedHint?: string
  initialSelectedIds?: readonly string[]
  onClose: () => void
  onReload: () => Promise<void>
}) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const members = useMemo(() => new Set([...snapshot.humans.map((h) => h.id), ...snapshot.agents.map((a) => a.id)]), [snapshot.agents, snapshot.humans])
  const requests = useReplica(myAgentJoinRequests, [chatId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const inviteLink = useMemo(() => groupInviteLinkFor(settings), [settings])
  const reloadRequests = () => myAgentJoinRequests.refresh(chatId)
  // gugu-dev#2745 A bot removed from this group can only come back here (外部接入); one waiting for approval is not removed.
  const { bots } = useGroupBots(chatId)
  const removedBots = useMemo(() => new Map((bots ?? []).filter((bot) => !bot.seated && !bot.pending).map((bot) => [bot.id, bot])), [bots])
  const returningBots = useMemo(() => new Map([...removedBots].map(([id, bot]) => [id, bot.origin])), [removedBots])

  const add = async (ids: string[]): Promise<string[] | void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const results = await Promise.allSettled(ids.map(async (id) => removedBots.has(id) ? (await currentGroupAdmin()).addAgent(chatId, id) : chatService.inviteGroupMember(chatId, id)))
      await onReload()
      const failed = ids.filter((_, i) => results[i].status === 'rejected')
      const pendingApproval = results.filter((r) => r.status === 'fulfilled' && r.value.status === 'pending_approval').length
      const invited = results.filter((r) => r.status === 'fulfilled' && r.value.status === 'pending').length
      if (pendingApproval > 0) await reloadRequests().catch(() => undefined)
      setNotice([
        pendingApproval > 0 ? t('group.picker.pendingApproval', { count: pendingApproval }) : '',
        invited > 0 ? t('group.picker.invitationSent', { count: invited }) : '',
      ].filter(Boolean).join(' ') || null)
      if (failed.length === 0) {
        if (pendingApproval === 0 && invited === 0) onClose()
        return []
      }
      const reason = groupJoinError({ message: reasonOf((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason) }).message
      const succeeded = ids.length - failed.length
      setError(succeeded > 0
        ? t('group.picker.partialFailure', { succeeded, failed: failed.length, reason })
        : t('group.picker.allFailed', { failed: failed.length, reason }))
      return failed
    } catch (err) {
      setError(groupJoinError({ message: reasonOf(err) }).message)
    } finally {
      setBusy(false)
    }
  }

  // Not read yet: an agent's line is a placeholder, ❌ its usual line that then turns into「审批中」.
  const botNote = (id: string) => {
    const bot = removedBots.get(id)
    return bot ? groupBotPollLine(t, bot, Date.now()) : undefined
  }
  const agentNote = (id: string) => botNote(id) ?? (requests.state === 'unknown' ? <Unknown className="w-16" />
    : requests.state !== 'value' ? undefined
    : requests.value.get(id) === 'pending' ? t('group.picker.agentRequestPending')
    : requests.value.get(id) === 'rejected' ? t('group.picker.agentRequestRejected') : undefined)
  const requestsError = requests.state === 'error' ? groupPanelError(requests.error) : null

  return (
    <Sheet onClose={onClose} {...MEMBER_PICKER_SHEET} focusFrame={mobile} fullScreenMobile={false} mobileHeight="87dvh" testId="group-add-members-sheet" ariaLabel={t('group.picker.title')}>
      <MemberPicker
        title={t('group.picker.title')}
        heading={mobile ? <PhoneBottomSheetHeader title={t('group.picker.title')} closeLabel={t('common.close')} onClose={onClose} /> : undefined}
        underlineMobileSources={mobile}
        confirmLabel={(count) => (count > 0 ? t('group.picker.addWithCount', { count }) : t('group.picker.add'))}
        busy={busy}
        busyLabel={t('group.picker.adding')}
        lockedIds={members}
        initialSelectedIds={initialSelectedIds}
        peopleDenied={canInviteHumans ? undefined : humanDeniedHint ?? t('group.picker.humanPermissionHint')}
        agentNote={agentNote}
        returningBots={returningBots}
        actions={inviteLink ? <GroupInviteActions appearance={mobile ? 'tray' : undefined} inviteLink={inviteLink} groupName={settings?.name} snapshot={snapshot} /> : undefined}
        empty={inviteLink ? <GroupInviteCode inviteLink={inviteLink} groupName={settings?.name} snapshot={snapshot} /> : undefined}
        footer={error || notice || requestsError ? (
          <p role={error || !notice ? 'alert' : 'status'} className={error || !notice ? '!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]' : '!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--text-secondary)]'}>{error ?? notice ?? requestsError}</p>
        ) : null}
        onConfirm={add}
        onClose={onClose}
      />
    </Sheet>
  )
}
