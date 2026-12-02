import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { GroupChatSettings, GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { chatService } from '../../lib/chat'
import { groupJoinError } from '../../lib/groupAgentJoinService'
import { myAgentJoinRequests } from '../../lib/agentJoinRequests'
import { useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { MEMBER_PICKER_SHEET, MemberPicker } from '../member-picker/MemberPicker'
import { Sheet } from '../ui/Sheet'
import { GroupInviteActions, GroupInviteCode } from './GroupInviteShare'
import { groupInviteLinkFor } from '../../lib/groupInviteShareUrl'

const reasonOf = (error: unknown) => String((error as Error)?.message ?? error)

type InvitationResult = PromiseSettledResult<Awaited<ReturnType<typeof chatService.inviteGroupMember>>>

function summarizeInvitations(ids: string[], results: InvitationResult[]) {
  const failed = ids.filter((_, index) => results[index].status === 'rejected')
  const pendingApproval = results.filter((result) => result.status === 'fulfilled' && result.value.status === 'pending_approval').length
  const invited = results.filter((result) => result.status === 'fulfilled' && result.value.status === 'pending').length
  return { failed, pendingApproval, invited }
}

function useGroupInvitationSubmission(
  chatId: string,
  onReload: () => Promise<void>,
  onClose: () => void,
  t: TFunction<'messaging'>,
) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const reloadRequests = () => myAgentJoinRequests.refresh(chatId)

  const add = async (ids: string[]): Promise<string[] | void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const results = await Promise.allSettled(ids.map((id) => chatService.inviteGroupMember(chatId, id)))
      await onReload()
      const { failed, pendingApproval, invited } = summarizeInvitations(ids, results)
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

  return { busy, error, notice, add }
}

function invitationFeedback(error: string | null, notice: string | null, requestsError: string | null) {
  if (!error && !notice && !requestsError) return null
  const alert = error || !notice
  const style = alert
    ? '!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]'
    : '!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--text-secondary)]'
  return <p role={alert ? 'alert' : 'status'} className={style}>{error ?? notice ?? requestsError}</p>
}

// 群里「添加成员」= 与新建群聊同一个选择器;已在群里的勾着、不能取消。人与 Agent 走同一个 inviteGroupMember:
// 关系内的直接加入,其余发邀请,需审批的群里 Agent 落一条待审请求。成功的从候选里变成「已在群里」,失败的留在已选里重试。
export function AddGroupMembers({ chatId, snapshot, settings, canInviteHumans, humanDeniedHint, initialSelectedIds, onClose, onReload }: {
  chatId: string
  snapshot: GroupCollabSnapshot
  /** 有了才画群的邀请链接 / 二维码(groupInviteLinkFor 判定)。 */
  settings: GroupChatSettings | null
  canInviteHumans: boolean
  /** 不能邀请人类时那一页说的话;不给 = 权限不够那一句(项目群有自己的原因)。 */
  humanDeniedHint?: string
  initialSelectedIds?: readonly string[]
  onClose: () => void
  onReload: () => Promise<void>
}) {
  const { t } = useTranslation('messaging')
  const members = useMemo(() => new Set([...snapshot.humans.map((h) => h.id), ...snapshot.agents.map((a) => a.id)]), [snapshot.agents, snapshot.humans])
  const requests = useReplica(myAgentJoinRequests, [chatId])
  const { busy, error, notice, add } = useGroupInvitationSubmission(chatId, onReload, onClose, t)
  const inviteLink = useMemo(() => groupInviteLinkFor(settings), [settings])

  // Not read yet: an agent's line is a placeholder, ❌ its usual line that then turns into「审批中」.
  const agentNote = (id: string) => requests.state === 'unknown' ? <Unknown className="w-16" />
    : requests.state !== 'value' ? undefined
    : requests.value.get(id) === 'pending' ? t('group.picker.agentRequestPending')
    : requests.value.get(id) === 'rejected' ? t('group.picker.agentRequestRejected') : undefined
  const requestsError = requests.state === 'error' ? reasonOf(requests.error) : null

  return (
    <Sheet onClose={onClose} {...MEMBER_PICKER_SHEET} ariaLabel={t('group.picker.title')}>
      <MemberPicker
        title={t('group.picker.title')}
        confirmLabel={(count) => (count > 0 ? t('group.picker.addWithCount', { count }) : t('group.picker.add'))}
        busy={busy}
        busyLabel={t('group.picker.adding')}
        lockedIds={members}
        initialSelectedIds={initialSelectedIds}
        peopleDenied={canInviteHumans ? undefined : humanDeniedHint ?? t('group.picker.humanPermissionHint')}
        agentNote={agentNote}
        actions={inviteLink ? <GroupInviteActions inviteLink={inviteLink} groupName={settings?.name} snapshot={snapshot} /> : undefined}
        empty={inviteLink ? <GroupInviteCode inviteLink={inviteLink} groupName={settings?.name} snapshot={snapshot} /> : undefined}
        footer={invitationFeedback(error, notice, requestsError)}
        onConfirm={add}
        onClose={onClose}
      />
    </Sheet>
  )
}
