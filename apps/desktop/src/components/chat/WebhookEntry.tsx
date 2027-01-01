import { useTranslation } from 'react-i18next'
import { Plug } from '@/lib/icons'
import { DetailsGroupTitle, DetailsList, DetailsRow } from '../details/DetailsParts'
import { Unknown } from '../ui/Unknown'
import { settingsSectionLabelStyle } from './groupSettingsStyles'
import { SettingsNavRow } from './groupSettingsUi'
import { useGroupWebhooks } from './useGroupWebhooks'

/** What the row says at its end: how many there are. */
function useWebhookCountText(chatId: string) {
  const { t } = useTranslation('messaging')
  const count = useGroupWebhooks(chatId).hooks?.length ?? null
  return count === null ? <Unknown className="w-[4ch]" /> : count ? t('group.webhooks.navCount', { count }) : t('group.webhooks.navNone')
}

/** A chat's webhook row in the desktop details, opening the list. */
export function WebhookRow({ chatId, onOpen, testId, chevron = true }: { chevron?: boolean; chatId: string; onOpen: () => void; testId: string }) {
  const { t } = useTranslation('messaging')
  return <DetailsRow icon={<Plug />} label={t('group.webhooks.title')} testId={testId} chevron={chevron} onClick={onOpen} end={useWebhookCountText(chatId)} />
}

/** The same row on a phone's details page, drawn as that page draws its other rows. */
function PhoneWebhookRow({ chatId, onOpen, testId }: { chatId: string; onOpen: () => void; testId: string }) {
  const { t } = useTranslation('messaging')
  return <SettingsNavRow title={t('group.webhooks.title')} testId={testId} onClick={onOpen} value={useWebhookCountText(chatId)} />
}

/** The chat details' section for it: a private chat with one's own agent shown as a chat, or a group's topic. */
export function WebhookEntry({ chatId, onOpen, testId, phone }: { chatId: string; onOpen: () => void; testId: string; phone: boolean }) {
  const { t } = useTranslation('messaging')
  const heading = t('group.settings.sectionExternal')
  if (phone) return <>
    <div className="gg-room-section-heading" style={settingsSectionLabelStyle}>{heading}</div>
    <PhoneWebhookRow chatId={chatId} onOpen={onOpen} testId={testId} />
  </>
  return <>
    <DetailsGroupTitle>{heading}</DetailsGroupTitle>
    <DetailsList><WebhookRow chatId={chatId} onOpen={onOpen} testId={testId} /></DetailsList>
  </>
}
