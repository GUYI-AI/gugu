import { useTranslation } from 'react-i18next'
import type { HistoryWindow } from '@/store/chatHistoryWindow'
import { COLOR_ACCENT, COLOR_ON_ACCENT } from './chatPresentation'
import { TopicAttention } from './GroupTopicsRows'

/** The existing new-message/return-latest control, backed by the shared tail policy. calls = calls below the viewport. */
export function ChatTailNotice({ window, calls = 0, onClick }: { window?: HistoryWindow; calls?: number; onClick: () => void }) {
  const { t } = useTranslation('messaging')
  const count = window?.newMessageCount ?? 0
  if (!(count > 0 || window?.hasNewer || calls > 0)) return null
  return (
        <div
          data-tail-notice=""
          onClick={onClick}
          style={{
            position: 'absolute',
            bottom: '180px',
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
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--spacing-xs)',
          }}
        >
          {count > 0 ? t('chatArea.newMessages', { count }) : t('chatArea.returnToLatest')}
          <TopicAttention calls={calls} unread={false} />
          {(count > 0 || calls > 0) && ' ↓'}
        </div>
  )
}
