import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { Settings } from '@/lib/icons'
import { metadataSeparator } from '@/i18n/format'
import { openLinkTarget } from '@/lib/guguLinks'
import { groupBotPollLine, type MyBot } from '@/lib/groups/groupBots'
import { openInfoTab } from '@/session/renderer/features/chats/chat-tabs/chat-layouts'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useChatStoreSelect } from '../../store/chatContext'
import { Avatar } from '../Avatar'
import { Chip } from '../ui/Chip'
import { profileCardStyles as styles } from './contactsPanelStyles'
import { ProfileCardAction } from './ProfileCardAction'

/**
 * gugu-dev#2745 One of the viewer's group bots, opened from contacts (desktop pane, phone partner page): where it runs
 * and when it last came instead of a device and a status; its one action is its settings page in the group it sits in.
 */
export function BotContactCard({ contact, bot }: { contact: ContactUser; bot: MyBot }) {
  const { t } = useTranslation('messaging')
  const groupName = useChatStoreSelect((store) => store.chats.find((chat) => chat.id === bot.homeChatId)?.name ?? null)
  const openSettings = () => {
    void openLinkTarget({ kind: 'chat', chatId: bot.homeChatId }).then(() => openInfoTab(bot.homeChatId, `bot:${bot.id}`))
  }
  return (
    <div className={styles.card} data-testid="bot-contact-card">
      <div className={cn(styles.avatarBase, styles.avatarRound)}>
        <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size={96} isAgent />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <span className={styles.name}>{contact.display_name}</span>
        <Chip appearance="filled" className="shrink-0">{t('message.botTag')}</Chip>
      </div>
      <div className={styles.statusBase}>{[t('group.bots.external'), bot.origin].filter(Boolean).join(metadataSeparator())}</div>
      <div className={styles.statusBase} data-testid="bot-contact-poll">{groupBotPollLine(t, bot, Date.now())}</div>
      {groupName ? <div className={styles.statusBase}>{t('group.bots.inGroup')}{metadataSeparator()}{groupName}</div> : null}
      <div className={styles.actions}>
        <ProfileCardAction icon={Settings} label={t('group.bots.settings')} testId="bot-contact-settings" onClick={openSettings} />
      </div>
    </div>
  )
}
