import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useEffect, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { Switch } from '../ui/Switch'
import { useHasSeat } from '../../hooks/useHasSeat'
import { ChatNotificationLevelControl } from './ChatNotificationLevelControl'
import { SettingsPageHead } from './groupSettingsUi'
import { settingsMobileBodyStyle, settingsSectionLabelStyle } from './groupSettingsStyles'
import { groupPanelError } from './groupPanelError'
import { Bell, BellOff, Pin } from '@/lib/icons'
import { DetailsList, DetailsRow, DetailsSegmented, DetailsSwitch } from '../details/DetailsParts'

// @@@6418 会话管理动作(通知 / 置顶;查找聊天记录只在页头「…」里,❌ 这里再放一份)。单聊和群聊的设置抽屉共用这一份 ——
// 从 ChatAreaPanel 搬出来,群设置不再是「单聊有、群聊没有」。
interface ChatManagementActionsProps {
  activeChat: ChatItem
  onSetNotificationLevel: (level: NotificationLevel) => Promise<void>
  onTogglePinned: (pinned: boolean) => Promise<void>
  appearance: 'settings' | 'details' | 'card'
  /** The group title over these rows: it goes with them. */
  heading?: ReactNode
}

/** The phone settings header, scrolling body and chat controls are the same for every conversation. */
export function PhoneChatDetails({ children, onClose, scrollRef, footer, ...actions }: Omit<ChatManagementActionsProps, 'appearance'> & {
  children: ReactNode
  onClose: () => void
  scrollRef?: Ref<HTMLDivElement>
  footer?: ReactNode
}) {
  const { t } = useTranslation('messaging')
  return <>
    <SettingsPageHead title={t(actions.activeChat.kind === 'group' ? 'header.groupInfoAndSettings' : 'chatArea.settings.conversation')} onClose={onClose} mobile phoneTopic={actions.activeChat.kind === 'topic'} />
    <div ref={scrollRef} data-phone-details={actions.activeChat.kind} style={settingsMobileBodyStyle}>
      {children}
      <ChatManagementActions {...actions} appearance="settings"
        heading={<div className="gg-room-section-heading" style={settingsSectionLabelStyle}>{t('group.settings.sectionChat')}</div>} />
      {footer}
    </div>
  </>
}

const COLUMN_STYLE: CSSProperties = { display: 'flex', flexDirection: 'column' }
const ERROR_STYLE: CSSProperties = {
  padding: '7px 8px', borderRadius: 'var(--radius-document)',
  background: 'var(--danger-tint)', color: 'var(--danger-fg)', fontSize: 'var(--font-caption)', lineHeight: '15px',
}
const NOTIFICATION_LEVELS: readonly NotificationLevel[] = ['all', 'important', 'none']

/** My own settings for a conversation: nothing to set for one I am not in. */
export function ChatManagementActions({ activeChat, onSetNotificationLevel, onTogglePinned, appearance, heading }: ChatManagementActionsProps) {
  const { t } = useTranslation('messaging')
  const seated = useHasSeat(activeChat)
  const errorStyle = { ...ERROR_STYLE, margin: appearance === 'details' ? '0 0 8px' : '8px 0 0' }
  const [settingNotificationLevel, setSettingNotificationLevel] = useState(false)
  const [pinning, setPinning] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const notificationLevel = activeChat.notification_level ?? 'all'

  useEffect(() => {
    setActionError(null)
  }, [activeChat.id])

  const setLevel = (level: NotificationLevel) => {
    if (level === notificationLevel) return
    setSettingNotificationLevel(true)
    setActionError(null)
    onSetNotificationLevel(level)
      .catch((err: unknown) => {
        setActionError(t('chatArea.management.notificationFailed', { reason: groupPanelError(err, 'chat/notification-level') }))
      })
      .finally(() => setSettingNotificationLevel(false))
  }
  const setPinned = (next: boolean) => {
    setPinning(true)
    setActionError(null)
    onTogglePinned(next)
      .catch((err: unknown) => {
        setActionError(t('chatArea.management.pinFailed', { reason: groupPanelError(err, 'chat/pin') }))
      })
      .finally(() => setPinning(false))
  }
  if (!seated) return null
  if (appearance === 'card') {
    const notify = notificationLevel !== 'none'
    return <>
      <div className="gg-room-shortcuts">
        <ButtonPrimitive type="button" role="switch" aria-checked={notify} disabled={settingNotificationLevel}
          onClick={() => setLevel(notify ? 'none' : 'all')}>
          {notify ? <Bell /> : <BellOff />}{t('conversationCard.notifications')}
        </ButtonPrimitive>
        <ButtonPrimitive type="button" role="switch" aria-checked={Boolean(activeChat.is_pinned)} disabled={pinning}
          onClick={() => setPinned(!activeChat.is_pinned)}>
          <Pin />{t('chatArea.management.pin')}
        </ButtonPrimitive>
      </div>
      {actionError && <div role="alert" style={errorStyle}>{actionError}</div>}
    </>
  }
  // 第 16 版详情(设计稿「聊天」那一组):消息通知三档、置顶对话,同一组处理,只是画法不同。
  if (appearance === 'details') return (<>
    {heading}
    <DetailsList>
      {actionError ? <div role="alert" style={errorStyle}>{actionError}</div> : null}
      <DetailsRow icon={<Bell />} label={t('conversationCard.notifications')} testId="chat-details-notifications"
        end={<DetailsSegmented value={notificationLevel} onChange={(level) => { if (!settingNotificationLevel) setLevel(level) }}
          options={NOTIFICATION_LEVELS.map((level) => ({ value: level, label: t(`chatArea.notificationLevel.${level}`) }))} />} />
      <DetailsRow icon={<Pin />} label={t('chatArea.management.pin')} testId={AUTOMATION_TEST_IDS.chatDrawerPinSwitch}
        end={<DetailsSwitch on={Boolean(activeChat.is_pinned)} onChange={(next) => { if (!pinning) setPinned(next) }} label={activeChat.is_pinned ? t('chatArea.management.unpin') : t('chatArea.management.pin')} />} />
    </DetailsList>
  </>)

  return (<>
    {heading}
    <div style={COLUMN_STYLE}>
      {actionError ? <div role="alert" style={errorStyle}>{actionError}</div> : null}
      <div className="gg-room-notification">
        <span>{t('conversationCard.notifications')}</span>
        <ChatNotificationLevelControl
          value={notificationLevel}
          busy={settingNotificationLevel}
          onSelect={setLevel}
        />
      </div>
      <div className="gg-room-pin">
        <span>{t('chatArea.management.pin')}</span>
        {/* @@@3079 Switch 原语:同一套 --switch-* token、hover/focus-visible/disabled 齐全、
            prefers-reduced-motion 下自动静止。 */}
        <Switch
          data-testid={AUTOMATION_TEST_IDS.chatDrawerPinSwitch}
          aria-label={activeChat.is_pinned ? t('chatArea.management.unpin') : t('chatArea.management.pin')}
          disabled={pinning}
          checked={Boolean(activeChat.is_pinned)}
          onCheckedChange={setPinned}
        />
      </div>
    </div>
  </>)
}
