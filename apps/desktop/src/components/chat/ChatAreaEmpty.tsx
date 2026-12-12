import { useTranslation } from 'react-i18next'
import { MessageCircle } from '@/lib/icons'
import { PaneEmptyState } from '../ui/PaneEmptyState'

/** With no conversation selected there is no title bar; keep the empty pane draggable. */
export function ChatAreaEmpty({ caption }: { caption?: string }) {
  const { t } = useTranslation('messaging')
  return <div className="window-drag-region flex h-full flex-1 items-center justify-center overflow-hidden bg-[var(--bg)]">
    <PaneEmptyState icon={<MessageCircle size={26} color="var(--faint-fg)" />} caption={caption ?? t('chatArea.empty.chats')} />
  </div>
}
