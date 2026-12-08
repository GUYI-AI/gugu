import { useTranslation } from 'react-i18next'
import { Search, Star, StarFilled } from '@/lib/icons'
import { openGlobalSearch } from '@renderer/features/global-search/search-session'
import type { StarMessage } from '@/lib/messages/messageStar'
import { useMessageStarActions } from './useMessageStarActions'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'

export function MessageStarButton({ message }: { message: StarMessage }) {
  const { t } = useTranslation('messaging')
  const { starred, onStar } = useMessageStarActions(message)
  if (!starred) return null
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<IconButton size="sm" data-testid="message-star" aria-label={t('message.actions.starMenu')}
        className="gg-message-star">
        <StarFilled aria-hidden />
      </IconButton>} />
      <DropdownMenu.Content>
        <MenuItem icon={<Search size={15} />} data-testid="message-star-find" onClick={() => openGlobalSearch({ chips: [{ kind: 'in', chatId: message.chat_id }, { kind: 'type', type: 'starred' }] })}>{t('message.actions.findInSearch')}</MenuItem>
        <MenuItem icon={<Star size={15} />} data-testid="message-star-unstar" onClick={() => onStar?.(false)}>{t('message.actions.unstar')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
