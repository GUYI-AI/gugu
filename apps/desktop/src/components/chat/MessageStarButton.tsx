import { useTranslation } from 'react-i18next'
import { Search, Star } from '@/lib/icons'
import { searchStarredMessage } from '@renderer/features/global-search/search-session'
import type { StarMessage } from '@/lib/messages/messageStar'
import { useMessageStarActions } from './useMessageStarActions'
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
      <DropdownMenu.Trigger render={<button type="button" data-testid="message-star" aria-label={t('message.actions.starMenu')}
        className={`absolute -top-1 z-[1] grid size-5 place-items-center rounded-full border border-foreground/10 bg-background text-amber-600 shadow-sm focus-visible:outline dark:text-amber-400 ${mine ? '-left-1' : '-right-1'}`} />}>
        <Star size={12} fill="currentColor" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content>
        <MenuItem icon={<Search size={15} />} data-testid="message-star-find" onClick={() => searchStarredMessage(message)}>{t('message.actions.findInSearch')}</MenuItem>
        <MenuItem icon={<Star size={15} />} data-testid="message-star-unstar" onClick={() => onStar?.(false)}>{t('message.actions.unstar')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
