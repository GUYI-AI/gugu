import { messageForUser } from '@/lib/userFacingError'
import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation'
import { platform } from '@/platform'
import { rendererLogger } from '@/lib/log'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
/**
 * AgentSharePane — "分享" pane (data-aset="share-act")
 *
 * Per design (share-act).
 * The design clicks "share-act" tab to open the standalone #share-scrim modal.
 * In the gugu pane architecture this content is embedded inside the modal body.
 *
 * 转发给联系人 tab:打开 ShareAgentModal(与通讯录「分享」同一个弹层,给好友发入群邀请)。
 *
 * 对外分享 tab (external link / QR):
 *   - 「开启 / 关闭对外分享」→ 通讯录 setAgentPublic(true/false),与通讯录名片的「设为公开 / 非公开」同一个动作(公开 = 铸咕咕号,号随之进通讯录)。
 *   - 链接与 QR 都是这只 agent 的个人短码 /j/?<咕咕号>(qrPayload.ts createGuguQrUrl),与名片海报同一个码。
 */

import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQrCode } from '../../lib/qrCode'
import type { AgentSettingsPaneProps } from './types'
import { useContactsStore } from '../../store/contactsContext'
import { createContactQrPayload, createGuguQrUrl } from '@gugu/core/shared/qrPayload'
import type { ContactUser, ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { asClass, cx, shareSegmentButtonClass } from './agentSettingsStyles'
import { ShareAgentModal } from '../contacts/ShareAgentModal'
import { Button } from '../ui/Button'

// ─── sub-components ──────────────────────────────────────────────────────────

/** 转发给联系人 tab:打开通讯录「分享」同一个弹层(ShareAgentModal),勾好友后再邀请。 */
function FwdPanel({ contacts, agent }: { contacts: ContactUser[]; agent: ContactUser }) {
  const { t } = useTranslation('agents')
  const [picking, setPicking] = useState(false)
  return (
    <div className={asClass.shareFwd}>
      <Button className="w-full" variant="primary" data-testid="agent-share-pick-friends" onClick={() => setPicking(true)}>{t('settings.share.pickFriends')}</Button>
      {picking && <ShareAgentModal agent={agent} contacts={contacts} onClose={() => setPicking(false)} />}
    </div>
  )
}

/** 对外分享 tab content — 设计稿 lines 1084-1088。
 *  公开与否、咕咕号来自 AgentSettingsModal 每次渲染从通讯录读的那一份(setAgentPublic 之后由 putIdentities 更新),与 AgentShareHost 的名片同一份数据;
 *  开关两个方向都走 setAgentPublic。公开且号到了就是个人短码链接 + QR。 */
export function ExtPanel({ agent }: { agent: ContactWithProfile }) {
  const { t } = useTranslation('agents')
  const { setAgentPublic } = useContactsStore()
  const number = agent.gugu_number
  const shareUrl = typeof number === 'number' && Number.isInteger(number) && number > 0
    ? createGuguQrUrl(createContactQrPayload(number))
    : null
  const isPublic = agent.agent_public === true
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const qrReading = useQrCode(shareUrl && isPublic ? shareUrl : null, 132)
  const qr = qrReading.state === 'value' ? qrReading.value : null

  const togglePublic = useCallback(async () => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      // 公开 = 铸咕咕号;走通讯录的同一个动作,号随之进通讯录,下面的链接就地出现(与名片浮层同一条路)。
      await setAgentPublic(agent.id, !isPublic)
    } catch (err) {
      setError(messageForUser(err, { fallback: t(isPublic ? 'agentShare.makePrivateFailed' : 'agentShare.makePublicFailed', { ns: 'common' }), scope: 'agents/share' }))
    } finally {
      setSaving(false)
    }
  }, [agent.id, isPublic, saving, setAgentPublic, t])

  const handleCopy = useCallback(async () => {
    if (!shareUrl) return
    try {
      await platform.writeClipboardText(shareUrl)
      setCopied(true)
      setError(null)
      setTimeout(() => setCopied(false), COPY_CONFIRMATION_MS)
    } catch (error) {
      const reason = String((error as Error)?.message ?? error)
      rendererLogger('clipboard').error({ error: reason }, 'copy agent link failed')
      setError(safeFailureLine(reason))
    }
  }, [shareUrl])

  if (!isPublic) return (
    <div className={asClass.shareExt}>
      <Button className="w-full" variant="primary" onClick={() => void togglePublic()} disabled={saving}>
        {saving ? t('settings.share.enabling') : t('settings.share.enable')}
      </Button>
      {error && <div role="alert" className={asClass.shareError}>{error}</div>}
    </div>
  )

  // 已公开、号还没同步进通讯录的那一帧:不出半成品链接。
  if (!shareUrl) return null

  const qrElement = qr
    ? <img className={cx(asClass.shareQr, asClass.shareQrImage)} src={qr} alt={t('settings.share.qrAlt')} />
    : <div className={asClass.shareQr} />

  return (
    <div className={asClass.shareExt}>
      {/* .se-card — 设计稿 line 367;占位 QR 换成真二维码 */}
      <div className={asClass.shareExtCard}>
        {qrElement}
        <div style={{ fontSize: 'var(--font-body)', fontWeight: 600 }}>{t('settings.share.open')}</div>
        <div style={{ fontSize: 'var(--font-body)', color: 'var(--muted-fg)', marginTop: 3 }}>
          {t('settings.share.openHint')}
        </div>
      </div>
      {/* .se-link — 设计稿 line 369;个人短码链接。
          明文链接 user-select:text — 复制失败时(#1124)用户可手动选中复制（fail-loud 回退）。 */}
      <div className={asClass.shareLink}>
        <span data-testid="agent-share-link" style={{ userSelect: 'text' }}>{shareUrl}</span>
        <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
          {copied ? t('settings.share.copied') : t('settings.share.copy')}
        </Button>
      </div>
      <Button className="w-full" variant="secondary" data-testid="agent-share-disable" onClick={() => void togglePublic()} disabled={saving}>
        {t('settings.share.disable')}
      </Button>
      {error && <div role="alert" className={asClass.shareError}>{error}</div>}
    </div>
  )
}

// ─── main pane ───────────────────────────────────────────────────────────────

export function AgentSharePane({ agent, onClose: _onClose }: AgentSettingsPaneProps) {
  const { t } = useTranslation('agents')
  const { contacts } = useContactsStore()

  // Tab state: 'fwd' | 'ext'
  const [tab, setTab] = useState<'fwd' | 'ext'>('fwd')

  // Only show human contacts (not agents) for forwarding — filter same as ContactsPanel
  const humanContacts = useMemo(
    () => contacts.filter((c) => c.id !== agent.id && c.type !== 'agent'),
    [contacts, agent.id]
  )

  return (
    <div className={asClass.shareRoot}>
      {/* h3: "分享 Agent" */}
      <h3 className={asClass.shareTitle}>{t('settings.share.title')}</h3>

      {/* .share-seg */}
      <div className={asClass.shareSegment}>
        <button
          type="button"
          className={shareSegmentButtonClass(tab === 'fwd')}
          onClick={() => setTab('fwd')}
        >
          {t('settings.share.forward')}
        </button>
        <button
          type="button"
          className={shareSegmentButtonClass(tab === 'ext')}
          onClick={() => setTab('ext')}
        >
          {t('settings.share.external')}
        </button>
      </div>

      {/* panels */}
      {tab === 'fwd' && (
        <FwdPanel contacts={humanContacts} agent={agent} />
      )}
      {tab === 'ext' && (
        <ExtPanel agent={agent} />
      )}
    </div>
  )
}
