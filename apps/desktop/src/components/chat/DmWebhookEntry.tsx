import { useTranslation } from 'react-i18next'
import { Plug } from '@/lib/icons'
import { DetailsGroupTitle, DetailsList, DetailsRow } from '../details/DetailsParts'
import { Unknown } from '../ui/Unknown'
import { useGroupWebhooks } from './useGroupWebhooks'

/** A private chat's webhook row, as the group's management page has it: the count, opening the same list. */
export function DmWebhookRow({ chatId, onOpen, testId }: { chatId: string; onOpen: () => void; testId: string }) {
  const { t } = useTranslation('messaging')
  const count = useGroupWebhooks(chatId).hooks?.length ?? null
  return <DetailsRow icon={<Plug />} label={t('group.webhooks.title')} testId={testId} chevron onClick={onOpen}
    end={count === null ? <Unknown className="w-[4ch]" /> : count ? t('group.webhooks.navCount', { count }) : t('group.webhooks.navNone')} />
}

/** The chat details' section for it (a private chat with one's own agent shown as a chat, not as its session). */
export function DmWebhookEntry({ chatId, onOpen }: { chatId: string; onOpen: () => void }) {
  const { t } = useTranslation('messaging')
  return <>
    <DetailsGroupTitle>{t('group.settings.sectionExternal')}</DetailsGroupTitle>
    <DetailsList><DmWebhookRow chatId={chatId} onOpen={onOpen} testId="dm-settings-webhooks" /></DetailsList>
  </>
}
