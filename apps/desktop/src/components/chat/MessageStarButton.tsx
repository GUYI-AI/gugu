import { createContext, startTransition, useContext, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, Star, StarFilled } from '@/lib/icons'
import { openGlobalSearch } from '@renderer/features/global-search/search-session'
import type { StarMessage } from '@/lib/messages/messageStar'
import { useMessageStarActions } from './useMessageStarActions'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'

const ShowStars = createContext(true)

// One gate per keyed viewport. Opening a cached chat must paint the incoming messages
// before any timestamp attaches the account's star feed. A user-opened menu reads immediately.
export function MessageStars({ ready, children }: { ready: boolean; children: ReactNode }) {
  const [painted, setPainted] = useState(false)
  useEffect(() => {
    if (!ready || painted) return
    // A shared afterPaint flush may already be queued for the previous view's frame.
    // Only the first frame requested after this commit can release these readers.
    let task: number | undefined
    const frame = requestAnimationFrame(() => {
      task = window.setTimeout(() => startTransition(() => setPainted(true)))
    })
    return () => { cancelAnimationFrame(frame); window.clearTimeout(task) }
  }, [ready, painted])
  return <ShowStars.Provider value={painted}>{children}</ShowStars.Provider>
}

export function MessageStarButton({ message }: { message: StarMessage }) {
  return useContext(ShowStars) ? <StarButton message={message} /> : null
}

function StarButton({ message }: { message: StarMessage }) {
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
