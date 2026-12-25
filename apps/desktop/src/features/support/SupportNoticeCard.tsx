import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ComposerCardFrame } from '@/components/chat/ComposerCardView'
import { InlineAction } from '@/components/settings/addServer/InlineAction'
import { formatDate } from '@/i18n'
import { openCreditSettings } from '@/lib/billing/settingsDestination'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { CalendarClock, Check, Coins } from '@/lib/icons'
import type { SupportNotice } from './customerSupport'

const MARKS = { credits: Coins, expired: CalendarClock, fixed: Check }

/** Credits arrived, a membership ended, a reported problem is fixed: the support identity's own message, as a card. */
export function SupportNoticeCard({ notice, time, star }: { notice: SupportNotice; time: ReactNode; star?: ReactNode }) {
  const { t } = useTranslation('messaging')
  const Mark = MARKS[notice.kind]
  const date = notice.kind === 'credits' ? '' : formatDate(notice.at, { month: 'long', day: 'numeric' })
  const text = notice.kind === 'credits' ? t('customerSupport.notice.creditsText', { amount: formatCredits(notice.amount) })
    : notice.kind === 'expired' ? t('customerSupport.notice.expiredText', { date })
      : t('customerSupport.notice.fixedText', { date, words: notice.words })
  const note = notice.kind === 'credits' ? (notice.invite ? t('customerSupport.notice.invite') : '')
    : notice.kind === 'expired' ? t('customerSupport.notice.renew') : t('customerSupport.notice.update')
  return (
    <ComposerCardFrame cardType={notice.kind} mark={<Mark size={13} />} title={t(`customerSupport.notice.${notice.kind}`)} time={time} star={star} text={text} links>
      <span className="flex min-h-5 min-w-0 items-center gap-2 text-[length:var(--font-caption)] text-[var(--muted-fg)]">
        <span className="min-w-0">{note}</span>
        {notice.kind !== 'fixed' && <span className="ml-auto shrink-0">
          <InlineAction onClick={openCreditSettings}>{t(notice.kind === 'credits' ? 'customerSupport.notice.seeCredits' : 'customerSupport.notice.seeMembership')}</InlineAction>
        </span>}
      </span>
    </ComposerCardFrame>
  )
}
