import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExpertAvatar } from '@/components/ExpertAvatar'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { SettingsNote } from '@/components/settings/SettingsPrimitives'
import { Button } from '@/components/ui/Button'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { SearchField } from '@/components/ui/SearchField'
import { expertUpdate, isInstalled, type Expert } from '@/lib/experts'
import { retryOf } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { useTheme } from '@/store/theme'
import { ShelfSkeleton } from '@renderer/features/apps/panel/app-skeletons'
import { ExpertDetail, useExpertListing } from '@renderer/features/apps/panel/expert-market'
import { MarketDetailDialog } from '@renderer/features/apps/panel/market-detail-dialog'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { pickExpert } from '@renderer/features/sessions/expert-choice'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { mobileCreationDraftKey } from '../agent-watch/create-session-draft'
import { PhoneMarketAction, PhoneMarketFilters, PhoneMarketRow } from './PhoneMarketList'
import '@/session/renderer/index.css'

/** Experts follow the account, including when no computer is connected. */
export function PhoneExpertMarket({ installedOnly, onCreateAgent }: {
  installedOnly: boolean
  onCreateAgent?: () => void
}) {
  const ownerId = useAuth().user?.id
  const takeExpert = ownerId && onCreateAgent ? (expert: Expert, prompt?: string) => {
    const key = mobileCreationDraftKey(ownerId)
    pickExpert(key, expert)
    if (prompt) composerDrafts.set(key, [composerDrafts.get(key), prompt].filter(Boolean).join('\n'))
    onCreateAgent()
  } : undefined
  return <PhoneExpertShelf installedOnly={installedOnly} onUse={takeExpert} />
}

/** The market and a draft can open the same cards. The caller owns the destination of an expert and prompt. */
export function PhoneExpertShelf({ installedOnly, onUse }: {
  installedOnly: boolean
  onUse?: (expert: Expert, prompt?: string) => void
}) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const { theme } = useTheme()
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const titleId = useId()
  const { account, catalog, failed, loading, cards, choices, active, setCategory, categoryLabel, installs } = useExpertListing(query, installedOnly)
  const open = openId ? catalog?.byId[openId] : undefined
  const close = () => setOpenId(null)
  const takeExpert = onUse && open?.kind === 'expert' ? (expert: Expert, prompt?: string) => {
    close()
    onUse(expert, prompt)
  } : undefined
  const search = translate('expert.searchExperts')

  return <div className="flex flex-col gap-3" data-testid={installedOnly ? 'phone-experts-installed' : 'phone-experts-market'}>
    {installedOnly
      ? <SearchField className="phone-market-search" value={query} placeholder={search} onValueChange={setQuery}
          clearLabel={t('phoneMarket.clearSearch')} onClear={() => setQuery('')} />
      : <PhoneMarketFilters<typeof active> search={search} query={query} onQueryChange={setQuery}
          choices={choices} category={active} onCategoryChange={setCategory} />}
    {failed ? <div role="alert">
      <SettingsNote>{translate('apps.expertsUnavailable')}</SettingsNote>
      <Button variant="ghost" onClick={retryOf(failed)}>{t('phoneMarket.retry')}</Button>
    </div> : loading ? <ShelfSkeleton label={translate('apps.loading')} /> : <>
      <RefreshFailed reading={account} />
      <div>{cards.map(expert => {
        const show = () => setOpenId(expert.id)
        const status = expertUpdate(expert) ? translate('expert.hasUpdate') : isInstalled(expert) ? translate('expert.installed') : null
        return <PhoneMarketRow key={expert.id} name={expert.name} testId={`phone-expert-${expert.marketId ?? expert.id}`}
          description={[expert.profession, expert.market?.author ?? translate(expert.mine ? 'expert.mine' : 'expert.gone')].filter(Boolean).join(' · ')}
          icon={<ExpertAvatar expert={expert} size={42} />} onOpen={show}
          action={status ? <span className="phone-market-status">{status}</span>
            : <PhoneMarketAction name={expert.name} label={t('phoneMarket.install')} onClick={show} />} />
      })}</div>
      {!cards.length && <SettingsNote role="status">{query.trim() ? t('phoneMarket.noResults')
        : translate(installedOnly ? 'expert.noneInstalled' : 'expert.nothingHere')}</SettingsNote>}
    </>}
    {open && <MarketDetailDialog titleId={titleId} onClose={close}>
      <SessionUiTheme theme={theme} skin>
        <ExpertDetail expert={open} titleId={titleId} installs={installs(open)} categoryLabel={categoryLabel}
          onClose={close} onUse={takeExpert} installLabel={t('phoneMarket.install')} />
      </SessionUiTheme>
    </MarketDetailDialog>}
  </div>
}
