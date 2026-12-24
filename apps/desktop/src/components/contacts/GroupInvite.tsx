import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useGroupDisplayName } from '../../hooks/useGroupDisplayName'
import { messageForUser } from '@/lib/userFacingError';
/**
 * 群邀请一族 —— 从 ContactsPanel 抽出。
 *
 * 这五个组件（二维码分享 / 加群确认 / 公开群邀请行 / 群号搜索结果 / 加群弹层）
 * 共享同一件事：拿群号或邀请链接把人带进群。它们在 ContactsPanel 里分散在两处、
 * 相隔近两千行，中间隔着联系人详情、标签编辑、群聊详情等毫不相干的东西。
 * 放在一起既是内聚，也让 ContactsPanel 少背 500 行（该文件行数被 CI 冻结，只能减）。
 *
 * 视觉复用共享控件和字阶；二维码载荷、查询与入群流程留在原来的链路。
 */
import { useCallback, useState } from 'react'
import { X } from '@/lib/icons'
import type {
  ContactGroupChat,
  PublicGroupInviteGroup,
  PublicGroupInviteLookupResult,
} from '@gugu/core/shared/types/contacts'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { groupInviteLinkFor } from '../../lib/groupInviteShareUrl'
import { useGroupInviteJoin } from '../../lib/groups/groupInviteJoin'
import { GroupInviteCard } from '../groups/GroupInviteCard'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Sheet } from '../ui/Sheet'
import { useTranslation } from 'react-i18next'
import { GroupInviteActions } from '../chat/GroupInviteShare'
import { groupSettings } from '../chat/useGroupChatSettings'
import { groupRoster } from '../../hooks/useRoomCollab'
import { useReplica, retryOf } from '../../lib/replica'
import { RefreshFailed } from '../ui/RefreshFailed'
import { publicGroupInvite } from '../../lib/groups/publicGroupInvite'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'

/** The group card's invite actions (copy link and QR code). */
export function GroupInviteRow({ group }: { group: ContactGroupChat }) {
  // Only groups with a 群号 can be shared (channels and number-less groups never are).
  const hasGroupNumber = group.kind === 'group' && typeof group.public_id === 'number' && Number.isInteger(group.public_id) && group.public_id > 0
  // The group's own settings and roster readings (the same link and decision, groupInviteLinkFor, as its Invite sheet;
  // the poster needs the roster), ❌ a read of its own.
  const settings = useReplica(groupSettings, hasGroupNumber ? [group.id] : null)
  const roster = useReplica(groupRoster, hasGroupNumber ? [group.id, 'group'] : null)
  const failure = settings.state === 'error' ? settings.error : roster.state === 'error' ? roster.error : null
  const link = settings.state === 'value' ? groupInviteLinkFor(settings.value) : undefined

  // Sharing switched off, or not read yet: no invite actions. A failed read says why instead of hiding them.
  if (failure) return <span role="alert" className="self-center px-3 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{messageForUser(failure)}</span>
  if (!hasGroupNumber || !link || roster.state !== 'value') return null
  return <GroupInviteActions appearance="card" inviteLink={link} groupName={group.name} snapshot={roster.value} />
}

export function GroupJoinConfirmDialog({
  group,
  onConfirm,
  onCancel,
}: {
  group: Pick<PublicGroupInviteGroup, 'name' | 'public_id' | 'member_count' | 'join_mode'>
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useTranslation('contacts')
  const mobile = useMobileShell()
  const groupName = useGroupDisplayName(group)
  // #855 — guard against a double-click double-join (the join RPC's `joining` guard reads a stale
  // closure on concurrent calls, so disable at the button on first confirm).
  const [submitting, setSubmitting] = useState(false)
  // @@@group-join-mode (#1018 step3 #858) — approval 群文案为「申请加入」+ 审批提示。
  const isApproval = group.join_mode === 'approval'
  return (
    <Sheet
      onClose={onCancel}
      desktopWidth="380px"
      focusFrame={mobile}
      testId={AUTOMATION_TEST_IDS.groupJoinConfirmDialog}
      ariaLabel={t('groupInvite.confirmTitle')}
    >
      <div className="gg-group-join-confirm-body"
        style={{ position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' }}
      >
        {mobile && <PhoneBottomSheetHeader title={t(isApproval ? 'groupInvite.requestTitle' : 'groupInvite.joinTitle')} onClose={onCancel} />}
        <div style={{ padding: 20 }}>
          {!mobile && <div style={{ fontSize: 'var(--font-title)', lineHeight: 'var(--lh-title)', fontWeight: 600, color: 'var(--fg)', marginBottom: 8 }}>
            {isApproval ? t('groupInvite.requestTitle') : t('groupInvite.joinTitle')}
          </div>}
          <div
            style={{
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-surface)',
              background: 'var(--card)',
              padding: '12px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4
            }}
          >
            <div style={{ fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)', fontWeight: 600, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {groupName}
            </div>
            <div style={{ fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--text-secondary)' }}>
              {t('groupInvite.groupNumberHash', { number: group.public_id })}
            </div>
            <div style={{ fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--text-secondary)' }}>
              {t('groupInvite.memberCount', { count: group.member_count })}
            </div>
          </div>
          {isApproval ? (
            <div style={{ fontSize: 'var(--font-body)', color: 'var(--text-secondary)', marginTop: 8, lineHeight: 'var(--lh-body)' }}>
              {t('groupInvite.approvalHint')}
            </div>
          ) : null}
        </div>
        <div style={{ height: 56, borderTop: '1px solid var(--border-subtle)', padding: '0 16px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            onClick={onCancel}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            data-testid={AUTOMATION_TEST_IDS.groupJoinConfirmButton}
            disabled={submitting}
            onClick={() => { if (submitting) return; setSubmitting(true); onConfirm() }}
          >
            {isApproval ? t('groupInvite.requestJoin') : t('groupInvite.join')}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}

function PublicGroupInviteRow({
  group,
  canJoin,
  joining,
  joinError,
  onJoin,
}: {
  group: PublicGroupInviteGroup
  canJoin: boolean
  joining: boolean
  joinError: string | null
  onJoin: () => void
}) {
  const [confirmOpen, setConfirmOpen] = useState(false)

  return (
    <>
      <div style={{ padding: '0 10px' }}>
        <GroupInviteCard
          group={group}
          density="list"
          joinTokenAvailable={canJoin}
          joining={joining}
          joinError={joinError}
          onJoin={canJoin ? () => setConfirmOpen(true) : undefined}
        />
      </div>
      {confirmOpen && (
        <GroupJoinConfirmDialog
          group={group}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => { setConfirmOpen(false); onJoin() }}
        />
      )}
    </>
  )
}

function PublicGroupInviteSearchResult({
  lookup,
  canJoin,
  joining,
  joinError,
  onJoin,
  direct = false,
}: {
  lookup: PublicGroupInviteLookupResult | null
  canJoin: boolean
  joining: boolean
  joinError: string | null
  onJoin: () => void
  direct?: boolean
}) {
  const { t } = useTranslation('contacts')
  if (!lookup) return null
  if (lookup.status === 'not_found' || !lookup.group) {
    return <div style={{ padding: 16, color: 'var(--text-secondary)', fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)' }}>{t('groupInvite.notFound')}</div>
  }
  if (direct) return <GroupInviteCard
    group={lookup.group}
    density="list"
    className="gg-phone-join-invite"
    joinTokenAvailable={canJoin}
    joining={joining}
    joinError={joinError}
    onJoin={canJoin ? onJoin : undefined}
  />
  return <PublicGroupInviteRow group={lookup.group} canJoin={canJoin} joining={joining} joinError={joinError} onJoin={onJoin} />
}

// @@@1169 (b) - token-gated group join via a scanned/pasted invite QR (a /join/:inviteCode route).
// This replaces the retired 数字群号 SEARCH entry: a foreign group is reachable only through its invite
// QR (which carries the unguessable join_token), driven by qrScanRoute's 'group_join' route — bypassing
// the (removed) 群号 search box, so sequential-号 enumeration is impossible.
export function GroupInviteJoinModal({
  publicId,
  joinToken,
  onClose,
}: {
  publicId: number
  joinToken?: string
  onClose: () => void
}) {
  const { t } = useTranslation('contacts')
  const mobile = useMobileShell()
  const reading = useReplica(publicGroupInvite, [publicId])
  const { joining, joinError, join } = useGroupInviteJoin()
  const group = reading.state === 'value' ? reading.value.group : null

  const onJoin = useCallback(async () => {
    if (!group || !joinToken || joining) return
    const entry = publicGroupInvite.at(publicId)
    try {
      const result = await join(group, joinToken)
      entry.set({ status: result.status === 'joined' ? 'joined' : 'available', group: result.group })
      if (result.status === 'joined') onClose()
    } catch {
      // useGroupInviteJoin owns the localized error and logs the original failure.
    }
  }, [group, publicId, joinToken, joining, join, onClose])

  return (
    <Sheet
      onClose={onClose}
      desktopWidth="380px"
      mobileFitContent
      focusFrame={mobile}
      testId={mobile ? "group-invite-join-sheet" : undefined}
      ariaLabel={t('groupInvite.joinTitle')}
    >
      <div className="gg-group-invite-sheet-body"
        style={{ position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' }}
      >
        {mobile ? <PhoneBottomSheetHeader title={t('groupInvite.joinTitle')} onClose={onClose} /> : <div className="gg-group-invite-sheet-header" style={{ padding: 16, borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 'var(--font-title)', lineHeight: 'var(--lh-title)', fontWeight: 600, color: 'var(--fg)' }}>{t('groupInvite.joinTitle')}</span>
          <IconButton aria-label={t('common.close')} onClick={onClose}><X size={16} /></IconButton>
        </div>}
        {reading.state === 'unknown' ? (
          <div style={{ padding: 16, color: 'var(--text-secondary)', fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)' }}>{t('groupInvite.lookingUp')}</div>
        ) : reading.state === 'error' ? (
          <ReadFailedLine phone={(
            <div style={{ padding: 16, color: 'var(--danger-fg)', fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)' }}>
              {t('groupInvite.lookupFailed')}{' '}
              <Button variant="ghost" size="sm" onClick={retryOf(reading)}>{t('common.retry')}</Button>
            </div>
          )} className="p-4" message={t('groupInvite.lookupFailed')} onRetry={retryOf(reading)} />
        ) : (
          <>
            <PublicGroupInviteSearchResult direct={mobile} lookup={reading.value} canJoin={joinToken != null} joining={joining} joinError={joinError} onJoin={onJoin} />
            {/* Looked up before, its lookup again failing: what was read stays, the failure said with a retry (❌ drawn as current). */}
            {reading.error ? <div className="px-4 pb-4"><RefreshFailed reading={reading} /></div> : null}
          </>
        )}
      </div>
    </Sheet>
  )
}
