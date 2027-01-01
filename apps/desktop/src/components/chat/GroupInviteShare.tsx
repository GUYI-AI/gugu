import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { platform } from '@/platform'
import { Link, QrCode } from '@/lib/icons'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { faceImageUrl, identityFace } from '../../lib/identityFace'
import { useChatStore } from '../../store/chatContext'
import { QrImage } from '../QrImage'
import { SharePosterDialog } from '../SharePosterDialog'
import { useToast } from '../toastContext'
import { Button } from '../ui/Button'
import { GROUP_FACES } from './groupMemberModels'
import { useUnifiedMembers } from './useUnifiedMembers'
import { ProfileCardAction } from '../contacts/ProfileCardAction'

/** Displayed size of a group's own invite QR code. */
const GROUP_INVITE_QR_SIZE = 208

interface GroupInviteShareProps {
  /** groupInviteLinkFor 的结果:为 null(仅邀请群)时调用方不画这里的任何东西。 */
  inviteLink: string
  groupName: string | null | undefined
  snapshot: GroupCollabSnapshot
}

/**
 * @@@group-share 分享一个群 = 它的邀请链接(复制)和海报(带码)。两副样子共用这一份动作:
 * - GroupInviteActions:一排按钮,放在邀请单的确认按钮旁边,也是通讯录群资料上「邀请」那一行;
 * - GroupInviteCode:码直接画出来,是「没人可选」时邀请单的主体。
 */
/** `appearance="card"`: the profile card's light icon-and-text actions (the contacts group card), else the settings bar's buttons. */
export function GroupInviteActions({ appearance, ...props }: GroupInviteShareProps & { appearance?: 'card' | 'tray' }) {
  const { t } = useTranslation('messaging')
  const share = useGroupInviteShare(props)
  if (appearance) return (
    <div data-testid="group-invite-link" data-layout="bar" className={appearance === 'tray' ? 'gg-room-invite-actions' : 'contents'}>
      <ProfileCardAction icon={Link} label={t('group.settings.copyLink')} testId="group-invite-copy-link" title={props.inviteLink} onClick={share.copy} />
      <ProfileCardAction icon={QrCode} label={t('group.settings.qrCode')} testId="group-invite-qr" onClick={share.openPoster} />
      {share.poster}
    </div>
  )
  return (
    <div data-testid="group-invite-link" data-layout="bar" className="flex min-w-0 items-center gap-2">
      <Button variant="secondary" size="sm" data-testid="group-invite-copy-link" title={props.inviteLink} onClick={share.copy}>
        <Link size={14} />{t('group.settings.copyLink')}
      </Button>
      <Button variant="secondary" size="sm" data-testid="group-invite-qr" onClick={share.openPoster}>
        <QrCode size={14} />{t('group.settings.qrCode')}
      </Button>
      {share.poster}
    </div>
  )
}

export function GroupInviteCode(props: GroupInviteShareProps) {
  const { t } = useTranslation('messaging')
  const share = useGroupInviteShare(props)
  return (
    <div data-testid="group-invite-link" data-layout="main" className="flex flex-col items-center gap-5">
      <QrImage value={props.inviteLink} size={GROUP_INVITE_QR_SIZE} alt={t('group.settings.qrCode')} />
      <div className="flex min-w-0 items-center gap-2">
        <Button variant="primary" data-testid="group-invite-copy-link" title={props.inviteLink} onClick={share.copy}>
          <Link size={14} />{t('group.settings.copyLink')}
        </Button>
        <Button variant="secondary" data-testid="group-invite-qr" onClick={share.openPoster}>
          <QrCode size={14} />{t('sharing.posterTitle', { ns: 'contacts' })}
        </Button>
      </div>
      {share.poster}
    </div>
  )
}

function useGroupInviteShare({ inviteLink, groupName, snapshot }: GroupInviteShareProps) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const { identitiesById } = useChatStore('identitiesById')
  const [showPoster, setShowPoster] = useState(false)
  const unifiedMembers = useUnifiedMembers(snapshot)
  // @@@445/#2470 海报 canvas 不走 React Avatar → 按同一口径预解析成员头像。
  const copy = () => {
    void platform.writeClipboardText(inviteLink).then(
      () => toast(t('group.settings.inviteCopied'), 'success'),
      (error: unknown) => toast(t('actions.copyFailed', { ns: 'common' }), 'error', safeFailureLine(String((error as Error)?.message ?? error))),
    )
  }
  const totalMembers = snapshot.humans.length + snapshot.agents.length
  const poster = showPoster ? (
    <SharePosterDialog
      title={resolveOrLoud(groupName, 'group share poster title')}
      subtitle={t('group.settings.posterSubtitle', { count: totalMembers })}
      qrValue={inviteLink}
      memberAvatarUrls={unifiedMembers.slice(0, GROUP_FACES).map((m) => {
        const identity = identitiesById[m.id]
        return identity ? faceImageUrl(identityFace({ id: m.id, avatar: identity.avatar ?? null, type: identity.type }), `poster member "${identity.display_name || m.id}"`,
          // The poster is dark whatever the app's theme (sharePosterCanvas).
          { name: identity.display_name, theme: 'dark', stacked: true }) : null
      })}
      totalMemberCount={totalMembers}
      qrCaption={t('group.settings.posterQrCaption')}
      ctaText={t('group.settings.posterCta')}
      onClose={() => setShowPoster(false)}
    />
  ) : null
  return { copy, openPoster: () => setShowPoster(true), poster }
}
