import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { groupPanelError } from './groupPanelError'
import { useMobileShell } from '@/hooks/useMobileShell'
import './phone-details.css'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GroupChatSettings, GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useChatStore } from '@/store/chatContext'
import { chatService } from '../../lib/chat'
import { groupJoinError } from '../../lib/groupAgentJoinService'
import { myAgentJoinRequests } from '../../lib/agentJoinRequests'
import { useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { MEMBER_PICKER_SHEET, MemberPicker } from '../member-picker/MemberPicker'
import { Sheet } from '../ui/Sheet'
import { GroupInviteActions, GroupInviteCode } from './GroupInviteShare'
import { groupInviteLinkFor } from '../../lib/groupInviteShareUrl'
import { confirmInvite } from '../../lib/groups/inviteConfirm'
import { groupBotPollLine } from '../../lib/groups/groupBots'
import { useGroupBots } from './useGroupBots'
import { useOrganizationRoom } from './useOrganizationRoom'
import { useContactsStore } from '../../store/contactsContext'

const reasonOf = (error: unknown) => String((error as Error)?.message ?? error)

// 群里「添加成员」= 与新建群聊同一个选择器;已在群里的勾着、不能取消。人与 Agent 走同一个 inviteGroupMember:
// 关系内的直接加入,其余发邀请,需审批的群里 Agent 落一条待审请求。成功的从候选里变成「已在群里」,失败的留在已选里重试。
// 邀请进话题(topic)是同一个选择器:默认在「本群」;选了群外的,先走上面那一步进群,再和群里的一起拉进话题
// (话题只收来源群里的人;时间线上各记一行「加入了话题」),随后一条 @ 叫到他们;还在等同意 / 审批的,进群后再邀请。
export function AddGroupMembers({ chatId, topic, snapshot, settings, canInviteHumans, humanDeniedHint, initialSelectedIds, onClose, onReload }: {
  chatId: string
  /** Inviting into this topic of the group: its id and who already sits in it. */
  topic?: { id: string; members: ReadonlySet<string> }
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
  const { identitiesById, sendMessageToChat } = useChatStore('identitiesById', 'sendMessageToChat')
  const members = useMemo(() => new Set([...snapshot.humans.map((h) => h.id), ...snapshot.agents.map((a) => a.id)]), [snapshot.agents, snapshot.humans])
  const requests = useReplica(myAgentJoinRequests, [chatId])
  const { contacts } = useContactsStore()
  const agentIds = useMemo(() => snapshot.agents.map((agent) => agent.id), [snapshot.agents])
  const people = useMemo(() => contacts.flatMap((contact) => contact.type === 'agent' || members.has(contact.id) ? [] : [contact.id]).sort(), [contacts, members])
  const room = useOrganizationRoom(chatId, agentIds, people)
  // A topic seats its group's members: an organization's Agent is added to the group.
  const offers = useMemo(() => new Map(topic ? [] : room?.offers.map((offer) => [offer.contact.id, offer])), [room, topic])
  const organization = useMemo(() => room && offers.size ? { label: room.label, agents: [...offers.values()].map((offer) => offer.contact),
    denied: new Set([...offers.values()].filter((offer) => offer.denied !== null).map((offer) => offer.contact.id)) } : undefined, [room, offers])
  const [busy, setBusy] = useState(false)
  // Said once the additions start: while the person is still being asked nothing has, and the button keeps its own words (greyed).
  const [busyLabel, setBusyLabel] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // Inviting into a topic is not sharing the group: no link or code there.
  const inviteLink = useMemo(() => topic ? null : groupInviteLinkFor(settings), [topic, settings])
  const reloadRequests = () => myAgentJoinRequests.refresh(chatId)
  const group = useMemo((): ContactUser[] | undefined => topic && [...snapshot.humans, ...snapshot.agents].flatMap((member) => {
    const identity = identitiesById[member.id]
    return identity?.display_name ? [{ id: member.id, display_name: identity.display_name, avatar: identity.avatar ?? null, type: member.type === 'agent' ? 'agent' : 'human',
      owner_user_id: identity.owner_user_id ?? null, gugu_number: identity.gugu_number ?? null }] : []
  }), [topic, snapshot, identitiesById])

  const noticeOf = (pendingApproval: number, invited: number) => topic
    ? (pendingApproval + invited > 0 ? t('topic.invitedToGroupFirst') : null)
    : [
        pendingApproval > 0 ? t('group.picker.pendingApproval', { count: pendingApproval }) : '',
        invited > 0 ? t('group.picker.invitationSent', { count: invited }) : '',
      ].filter(Boolean).join(' ') || null
  // The topic seats only its group's members: whoever is in the group now is seated, then called by one addressed message.
  const intoTopic = async (seated: string[]) => {
    if (!topic || !seated.length) return
    await chatService.addTopicMembers(topic.id, seated)
    if (!await sendMessageToChat(topic.id, t('topic.invitationText'), { toUserIds: seated })) throw new Error(t('outbox.sendFailed'))
  }
  // gugu-dev#2745 A bot removed from this group can only come back here (外部接入); one waiting for approval is not removed.
  const { bots } = useGroupBots(chatId)
  const removedBots = useMemo(() => new Map((bots ?? []).filter((bot) => !bot.seated && !bot.pending).map((bot) => [bot.id, bot])), [bots])
  const returningBots = useMemo(() => new Map([...removedBots].map(([id, bot]) => [id, bot.origin])), [removedBots])

  const add = async (ids: string[]): Promise<string[] | void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const picked = ids.filter((id) => !members.has(id))
      // Asked once for everybody picked, before the first of them is added; on a no they stay picked.
      const go = await confirmInvite(chatId, picked.filter((id) => !offers.has(id)), 'add')
      if (!go) return ids
      const cleared = room && picked.length ? await room.prepare(picked) : { go: picked }
      if (!cleared) return ids
      const outside = cleared.go
      setBusyLabel(t('group.picker.adding'))
      const results = await Promise.allSettled(outside.map(async (id): Promise<{ status: string }> => room && offers.has(id)
        ? { status: await room.add(id) } : chatService.inviteGroupMember(chatId, id, go.confirmed)))
      if (outside.length) await onReload()
      const failed = outside.filter((_, i) => results[i].status === 'rejected')
      const statusOf = (...statuses: string[]) => outside.filter((_, i) => { const r = results[i]; return r.status === 'fulfilled' && statuses.includes(r.value.status) })
      const pendingApproval = statusOf('pending_approval').length
      const invited = statusOf('pending').length
      if (pendingApproval > 0) await reloadRequests().catch(() => undefined)
      await intoTopic([...ids.filter((id) => members.has(id)), ...statusOf('joined', 'already_member')])
      setNotice(noticeOf(pendingApproval, invited))
      if (failed.length === 0) {
        cleared.added?.()
        if (pendingApproval === 0 && invited === 0) onClose()
        return []
      }
      const reason = groupJoinError({ message: reasonOf((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason) }).message
      const succeeded = outside.length - failed.length
      setError(succeeded > 0
        ? t('group.picker.partialFailure', { succeeded, failed: failed.length, reason })
        : t('group.picker.allFailed', { failed: failed.length, reason }))
      return failed
    } catch (err) {
      setError(groupJoinError({ message: reasonOf(err) }).message)
    } finally {
      setBusy(false)
      setBusyLabel(undefined)
    }
  }

  // Not read yet: an agent's line is a placeholder, ❌ its usual line that then turns into「审批中」.
  const botNote = (id: string) => {
    const bot = removedBots.get(id)
    return bot ? groupBotPollLine(t, bot, Date.now()) : undefined
  }
  const requestNote = (id: string) => requests.state === 'unknown' ? <Unknown className="w-16" />
    : requests.state !== 'value' ? undefined
    : requests.value.get(id) === 'pending' ? t('group.picker.agentRequestPending')
    : requests.value.get(id) === 'rejected' ? t('group.picker.agentRequestRejected') : undefined
  // Into a topic, a person outside the group joins it first. Agents on offer are one's own: they just go in (add_group_agent).
  const note = (contact: ContactUser) => {
    const offer = offers.get(contact.id)
    return offer ? offer.denied ?? offer.line : usualNote(contact) ?? (contact.type === 'agent' ? undefined : room?.personLine(contact.id))
  }
  const usualNote = (contact: ContactUser) => contact.type === 'agent' ? botNote(contact.id) ?? requestNote(contact.id)
    : topic && !members.has(contact.id) ? t('topic.joinsGroupFirst') : undefined
  const title = topic ? t('topic.inviteTitle') : t('group.picker.title')
  const requestsError = requests.state === 'error' ? groupPanelError(requests.error) : null

  return (
    <Sheet onClose={onClose} {...MEMBER_PICKER_SHEET} focusFrame={mobile} fullScreenMobile={false} mobileHeight="87dvh" testId="group-add-members-sheet" ariaLabel={title}>
      <MemberPicker
        title={title}
        heading={mobile ? <PhoneBottomSheetHeader title={title} closeLabel={t('common.close')} onClose={onClose} /> : undefined}
        underlineMobileSources={mobile}
        confirmLabel={(count) => topic ? t('topic.sendInvitation') : count > 0 ? t('group.picker.addWithCount', { count }) : t('group.picker.add')}
        busy={busy}
        busyLabel={busyLabel}
        lockedIds={topic?.members ?? members}
        group={group}
        initialSelectedIds={initialSelectedIds}
        peopleDenied={canInviteHumans ? undefined : humanDeniedHint ?? t('group.picker.humanPermissionHint')}
        note={note}
        returningBots={returningBots}
        organization={organization}
        actions={inviteLink ? <GroupInviteActions appearance={mobile ? 'tray' : undefined} inviteLink={inviteLink} groupName={settings?.name} snapshot={snapshot} /> : undefined}
        empty={inviteLink ? <GroupInviteCode inviteLink={inviteLink} groupName={settings?.name} snapshot={snapshot} /> : undefined}
        footer={error || notice || requestsError ? (
          <p role={error || !notice ? 'alert' : 'status'} className={error || !notice ? '!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]' : '!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--text-secondary)]'}>{error ?? notice ?? requestsError}</p>
        ) : null}
        onConfirm={add}
        onClose={onClose}
      />
      {room?.overlay}
    </Sheet>
  )
}
