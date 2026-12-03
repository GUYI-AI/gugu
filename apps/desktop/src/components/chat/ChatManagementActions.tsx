import { useEffect, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { Switch } from '../ui/Switch'
import { ChatNotificationLevelControl } from './ChatNotificationLevelControl'
import { managementSettingsRowStyle } from './groupSettingsStyles'
import { rendererLogger } from '../../lib/log'
import { Bell, Pin } from '@/lib/icons'
import { DetailsList, DetailsRow, DetailsSegmented, DetailsSwitch } from '../details/DetailsParts'

const managementLog = rendererLogger('chat/management-actions')

// @@@6418 会话管理动作(通知 / 置顶;查找聊天记录只在页头「…」里,❌ 这里再放一份)。单聊和群聊的设置抽屉共用这一份 ——
// 从 ChatAreaPanel 搬出来,群设置不再是「单聊有、群聊没有」。
interface ChatManagementActionsProps {
  activeChat: ChatItem
  onSetNotificationLevel: (level: NotificationLevel) => Promise<void>
  onTogglePinned: (pinned: boolean) => Promise<void>
  /**
   * drawer = 单聊抽屉原样(行距 10、分隔线);settings = 嵌在群聊设置页里,
   * 与该页其它行同一套几何(13px 行距、整行 hover、无分隔线、行尾 chevron)—— 同一页里❌ 两种节奏。
   */
  appearance?: 'drawer' | 'settings' | 'details'
}

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 14px',
  cursor: 'pointer',
  fontSize: 'var(--font-body)',
  color: 'var(--text-primary)',
}
const STATIC_ROW_STYLE: CSSProperties = { ...ROW_STYLE, cursor: 'default' }
const COLUMN_STYLE: CSSProperties = { display: 'flex', flexDirection: 'column' }
const ERROR_STYLE: CSSProperties = {
  margin: '8px 14px 0', padding: '7px 8px', borderRadius: 'var(--radius-document)',
  background: 'var(--danger-tint)', color: 'var(--danger-fg)', fontSize: 'var(--font-caption)', lineHeight: '15px',
}
// 通知档位那一行:三段控件不收缩,标签 + 控件放不进一行(英文、窄抽屉)时控件整块换到下一行、仍贴右 ——
// ❌ 撑宽这一行,那会让外层滚动容器出横向滚动条。标签的 auto 右边距在一行时把控件推到行尾。
const WRAP_ROW: CSSProperties = { flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: 16, rowGap: 8 }
const WRAP_ROW_LABEL_STYLE: CSSProperties = { marginRight: 'auto' }
const APPEARANCE = {
  drawer: {
    staticRow: STATIC_ROW_STYLE,
    wrapRow: { ...STATIC_ROW_STYLE, ...WRAP_ROW } as CSSProperties,
    error: ERROR_STYLE,
  },
  settings: {
    staticRow: { ...managementSettingsRowStyle, cursor: 'default' } as CSSProperties,
    wrapRow: { ...managementSettingsRowStyle, cursor: 'default', ...WRAP_ROW } as CSSProperties,
    error: { ...ERROR_STYLE, margin: '8px 0 0' } as CSSProperties,
  },
  details: {
    staticRow: STATIC_ROW_STYLE,
    wrapRow: STATIC_ROW_STYLE,
    error: { ...ERROR_STYLE, margin: '0 0 8px' } as CSSProperties,
  },
}
const NOTIFICATION_LEVELS: readonly NotificationLevel[] = ['all', 'important', 'none']

export function ChatManagementActions({ activeChat, onSetNotificationLevel, onTogglePinned, appearance = 'drawer' }: ChatManagementActionsProps) {
  const { t } = useTranslation('messaging')
  const look = APPEARANCE[appearance]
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
        const message = String((err as Error)?.message ?? err)
        setActionError(t('chatArea.management.notificationFailed', { reason: message }))
        managementLog.error({ error: err, chatId: activeChat.id, level }, 'set notification level failed')
      })
      .finally(() => setSettingNotificationLevel(false))
  }
  const setPinned = (next: boolean) => {
    setPinning(true)
    setActionError(null)
    onTogglePinned(next)
      .catch((err: unknown) => {
        const message = String((err as Error)?.message ?? err)
        setActionError(t('chatArea.management.pinFailed', { reason: message }))
        managementLog.error({ error: err, chatId: activeChat.id, pinned: next }, 'pin chat failed')
      })
      .finally(() => setPinning(false))
  }
  // 第 16 版详情(设计稿「聊天」那一组):消息通知三档、置顶对话,同一组处理,只是画法不同。
  if (appearance === 'details') return (
    <DetailsList>
      {actionError ? <div role="alert" style={look.error}>{actionError}</div> : null}
      <DetailsRow icon={<Bell />} label={t('conversationCard.notifications')} testId="chat-details-notifications"
        end={<DetailsSegmented value={notificationLevel} onChange={(level) => { if (!settingNotificationLevel) setLevel(level) }}
          options={NOTIFICATION_LEVELS.map((level) => ({ value: level, label: t(`chatArea.notificationLevel.${level}`) }))} />} />
      <DetailsRow icon={<Pin />} label={t('chatArea.management.pin')} testId={AUTOMATION_TEST_IDS.chatDrawerPinSwitch}
        end={<DetailsSwitch on={Boolean(activeChat.is_pinned)} onChange={(next) => { if (!pinning) setPinned(next) }} label={activeChat.is_pinned ? t('chatArea.management.unpin') : t('chatArea.management.pin')} />} />
    </DetailsList>
  )

  return (
    <div style={COLUMN_STYLE}>
      {actionError ? <div style={look.error}>{actionError}</div> : null}
      <div style={look.wrapRow}>
        <span style={WRAP_ROW_LABEL_STYLE}>{t('chatArea.management.notifications')}</span>
        <ChatNotificationLevelControl
          value={notificationLevel}
          busy={settingNotificationLevel}
          onSelect={setLevel}
        />
      </div>
      <div style={look.staticRow}>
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
  )
}
