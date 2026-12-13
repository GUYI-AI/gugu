import { useTranslation } from 'react-i18next'
import type { HistoryWindow } from '@/store/chatHistoryWindow'
import { COLOR_ACCENT, COLOR_ON_ACCENT } from './chatPresentation'

/**
 * The existing new-message/return-latest control, backed by the shared tail policy.
 * It sits just above the bottom dock (running agents + composer): the dock writes its measured height as --chat-dock-h
 * on the [data-chat-dock-reads] elements of its column (ChatBottomDock @@@dock-height-rule), so a taller composer moves it up.
 */
export function ChatTailNotice({ window, onClick }: { window?: HistoryWindow; onClick: () => void }) {
  const { t } = useTranslation('messaging')
  if (!((window?.newMessageCount ?? 0) > 0 || window?.hasNewer)) return null
  return (
        <div
          data-testid="chat-tail-notice" data-chat-dock-reads=""
          onClick={onClick}
          style={{
            position: 'absolute',
            bottom: 'calc(var(--chat-dock-h, 0px) + 8px)',
            left: '50%',
            transform: 'translateX(-50%)',
            background: COLOR_ACCENT,
            color: COLOR_ON_ACCENT,
            padding: '4px 14px',
            borderRadius: 'var(--radius-xl)',
            fontSize: 'var(--font-caption)',
            cursor: 'pointer',
            zIndex: 'var(--z-float)',
            boxShadow: 'var(--shadow-lift)', // @@@shadow-lift (Refs #6105) 真浮层,走唯一那一档(--shadow-card 已随阴影清零删掉)
            whiteSpace: 'nowrap',
            userSelect: 'none',
          }}
        >
          {(window?.newMessageCount ?? 0) > 0 ? t('chatArea.newMessages', { count: window!.newMessageCount }) : t('chatArea.returnToLatest')}
        </div>
  )
}
