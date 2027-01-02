import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { Settings } from '@/lib/icons'
import { groupBotPollLine, type MyBot } from '@/lib/groups/groupBots'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useChatStoreSelect } from '../../store/chatContext'
import { Avatar } from '../Avatar'
import { MyBotDialog } from '../bots/MyBotDialog'
import { useMyBots } from '../chat/useGroupBots'
import { Chip } from '../ui/Chip'
import { profileCardStyles as styles } from './contactsPanelStyles'
import { ProfileCardAction } from './ProfileCardAction'

/**
 * gugu-dev#2745 One of the viewer's bots, opened from contacts (desktop pane, phone partner page): what product it comes from and
 * when it last came instead of a device and a status; its one action is its settings.
 */
export function BotContactCard({ contact, bot }: { contact: ContactUser; bot: MyBot }) {
  const { t } = useTranslation('messaging')
  const chats = useChatStoreSelect((store) => store.chats)
  const groupNames = bot.groups.flatMap((group) => chats.find((chat) => chat.id === group.chatId)?.name ?? []).join('、')
  const [settings, setSettings] = useState(false)
  const bots = useMyBots()
  return (
    <div className={styles.card} data-testid="bot-contact-card">
      <div className={cn(styles.avatarBase, styles.avatarShape)}>
        <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size={96} isAgent />
      </div>
      <div className={styles.name}>
        <span className="min-w-0 truncate">{contact.display_name}</span>
        <Chip appearance="filled" className="shrink-0">{t('message.botTag')}</Chip>
      </div>
      <div className={styles.statusBase}>{[t('group.bots.external'), bot.origin].filter(Boolean).join(' · ')}</div>
      <div className={styles.statusBase} data-testid="bot-contact-poll">{groupBotPollLine(t, bot, Date.now())}</div>
      {groupNames ? <div className={styles.statusBase}><span>{t('group.bots.inGroup')}</span><span className="text-[var(--fg)]">{groupNames}</span></div> : null}
      <div className={styles.actions}>
        <ProfileCardAction icon={Settings} label={t('group.bots.settings')} testId="bot-contact-settings" onClick={() => setSettings(true)} />
      </div>
      {settings ? <MyBotDialog bots={bots} botId={bot.id} onClose={() => setSettings(false)} /> : null}
    </div>
  )
}
