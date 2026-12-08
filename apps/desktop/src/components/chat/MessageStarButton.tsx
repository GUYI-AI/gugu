import { useTranslation } from 'react-i18next'
import { Search, Star, StarFilled } from '@/lib/icons'
import { openGlobalSearch } from '@renderer/features/global-search/search-session'
import type { StarMessage } from '@/lib/messages/messageStar'
import { useMessageStarActions } from './useMessageStarActions'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'

type Props = {
  message: StarMessage
  mine: boolean
}

export function MessageStarButton({ message, mine }: Props) {
  const { t } = useTranslation('messaging')
  const { starred, onStar } = useMessageStarActions(message)
  if (!starred) return null
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<IconButton size="sm" shape="pill" data-testid="message-star" aria-label={t('message.actions.starMenu')}
        className={`gg-message-star absolute top-0 -translate-y-1/2 z-[1] shadow-sm inset-ring inset-ring-[var(--border-subtle)] ${mine ? 'left-1.5 -translate-x-full' : 'right-1.5 translate-x-full'}`}>
        <StarFilled aria-hidden className="text-[var(--warn-fg)]" />
      </IconButton>} />
      <DropdownMenu.Content>
        <MenuItem icon={<Search size={15} />} data-testid="message-star-find" onClick={() => openGlobalSearch({ chips: [{ kind: 'in', chatId: message.chat_id }, { kind: 'type', type: 'starred' }] })}>{t('message.actions.findInSearch')}</MenuItem>
        <MenuItem icon={<Star size={15} />} data-testid="message-star-unstar" onClick={() => onStar?.(false)}>{t('message.actions.unstar')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
