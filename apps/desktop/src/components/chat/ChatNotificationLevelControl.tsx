import { useTranslation } from 'react-i18next'
import type { NotificationLevel } from '@gugu/core/shared/types/chat'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { Button } from '../ui/Button'

const OPTIONS: Array<{ level: NotificationLevel; testId: string }> = [
  { level: 'all', testId: AUTOMATION_TEST_IDS.chatDrawerNotifyLevelAll },
  { level: 'important', testId: AUTOMATION_TEST_IDS.chatDrawerNotifyLevelImportant },
  { level: 'none', testId: AUTOMATION_TEST_IDS.chatDrawerNotifyLevelNone },
]

export function ChatNotificationLevelControl({
  value,
  busy,
  onSelect,
}: {
  value: NotificationLevel
  busy: boolean
  onSelect: (level: NotificationLevel) => void
}) {
  const { t } = useTranslation('messaging')
  return (
    <div
      className="gg-room-levels"
      role="group"
      aria-label={t('chatArea.notificationLevel.label')}
      data-testid={AUTOMATION_TEST_IDS.chatDrawerNotifyLevel}
    >
      {OPTIONS.map((option) => {
        const active = option.level === value
        return (
          <Button
            key={option.level}
            variant="ghost"
            size="sm"
            className="min-h-0"
            data-testid={option.testId}
            aria-pressed={active}
            disabled={busy}
            onClick={() => onSelect(option.level)}
          >
            {option.level === 'all'
              ? t('chatArea.notificationLevel.all')
              : option.level === 'important'
                ? t('chatArea.notificationLevel.important')
                : t('chatArea.notificationLevel.none')}
          </Button>
        )
      })}
    </div>
  )
}
