import { lazy, Suspense, useState } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { ExpertAvatar } from '@/components/ExpertAvatar'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { ListRowContent } from '@/components/ui/ListRow'
import { ReadingSlot } from '@/components/ui/ReadingSlot'
import { SearchField } from '@/components/ui/SearchField'
import { Sheet } from '@/components/ui/Sheet'
import type { Expert } from '@/lib/experts'
import { Check, ChevronDown, ChevronLeft, LayoutGrid, UserRound, X } from '@/lib/icons'
import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useExpertPickerList } from '@renderer/features/apps/market-experts'
import { agentPlaceTriggerClassName } from '@renderer/features/sessions/agent-place'
import { useSessionMessages } from '@renderer/localization/use-session-messages'

const PhoneExpertShelf = lazy(() => import('../market/PhoneExpertMarket').then(module => ({ default: module.PhoneExpertShelf })))

type PickerProps = {
  choice: Expert | null
  onPick: (choice: Expert | null, prompt?: string) => void
}

export function PhoneExpertPicker({ choice, onPick, disabled, clearDisabled }: PickerProps & {
  disabled: boolean
  clearDisabled: boolean
}) {
  const { translate } = useSessionMessages()
  const [open, setOpen] = useState(false)
  const label = choice?.name ?? translate('expert.none')
  return <div className="gg-phone-target-expert flex max-w-full items-center">
    <ButtonPrimitive className={agentPlaceTriggerClassName} data-testid="phone-create-expert"
      aria-label={`${translate('expert.choose')} · ${label}`} aria-haspopup="dialog" aria-expanded={open}
      disabled={disabled} onClick={() => setOpen(true)}>
      {choice
        ? <span className="flex w-3 shrink-0 justify-center"><ExpertAvatar expert={choice} size={18} /></span>
        : <UserRound aria-hidden />}
      <span className="truncate">{label}</span>
      <ChevronDown aria-hidden />
    </ButtonPrimitive>
    {choice && <ButtonPrimitive className="grid w-[var(--control-h-touch)] shrink-0 place-items-center"
      data-testid="phone-create-expert-clear" aria-label={`${translate('expert.none')} · ${label}`}
      disabled={clearDisabled} onClick={() => onPick(null)}><X aria-hidden /></ButtonPrimitive>}
    {open && !disabled && <ExpertSheet choice={choice} onClose={() => setOpen(false)}
      onPick={(next, prompt) => { setOpen(false); onPick(next, prompt) }} />}
  </div>
}

/** Read the shared catalog only while choosing. A phone creates one agent at a time. */
function ExpertSheet({ choice, onPick, onClose }: PickerProps & { onClose: () => void }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const [marketOpen, setMarketOpen] = useState(false)
  const [query, setQuery] = useState('')
  const { catalog, rows, account, market } = useExpertPickerList('expert', query)
  const chosen = choice && (catalog?.byId[choice.id] ?? choice)
  const title = translate('expert.choose')
  const search = translate('expert.searchExperts')
  function option(expert: Expert | null) {
    const selected = expert === chosen
    return <Button key={expert?.id ?? 'none'} variant="ghost" size="option" className="gg-list-row gg-row" data-mobile=""
      data-testid={expert ? 'phone-expert-option' : 'phone-expert-none'} data-selected={selected || undefined}
      aria-pressed={selected} onClick={() => selected ? onClose() : onPick(expert)}>
      <ListRowContent mobile title={expert?.name ?? translate('expert.none')}
        leading={expert ? <ExpertAvatar expert={expert} size={32} /> : <span className="grid size-8 place-items-center"><UserRound size={18} aria-hidden /></span>}
        subtitle={expert ? expert.profession || expert.description : translate('expert.noneHint')}
        meta={selected && <Check size={18} aria-hidden />} />
    </Button>
  }
  const heading = marketOpen ? t('settings.nav.apps') : title
  const back = () => {
    setMarketOpen(false)
    return true
  }
  return <Sheet onClose={onClose} testId="phone-expert-picker" ariaLabel={heading} focusFrame
    onEscape={marketOpen ? back : undefined}>
    <div className="flex h-full min-h-0 flex-col">
      <PhoneBottomSheetHeader title={heading} onClose={onClose} leading={marketOpen &&
        <IconButton size="lg" aria-label={title} data-testid="phone-expert-market-back" onClick={back}><ChevronLeft /></IconButton>
      } />
      {marketOpen ? <div className="phone-market min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pb-4">
        <Suspense fallback={<p role="status">{translate('apps.loading')}</p>}>
          <PhoneExpertShelf installedOnly={false} onUse={onPick} />
        </Suspense>
      </div> : <>
        <div className="shrink-0 px-4 pb-2">
          <SearchField value={query} onValueChange={setQuery} placeholder={search} aria-label={search}
            clearLabel={t('phoneMarket.clearSearch')} onClear={() => setQuery('')} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 pb-2">
          {!query.trim() && option(null)}
          <ReadingSlot reading={account} placeholder="h-12 w-full">
            {() => <>
              {rows.map(option)}
              <ReadingSlot reading={market} placeholder="h-12 w-full">
                {() => !rows.length && <p className="p-3 text-center" role="status">
                  {query.trim() ? t('phoneMarket.noResults') : translate('expert.nothingHere')}
                </p>}
              </ReadingSlot>
            </>}
          </ReadingSlot>
        </div>
        <div className="gg-phone-composer-sheet-footer">
          <Button variant="ghost" className="w-full" data-testid="phone-expert-market" onClick={() => setMarketOpen(true)}>
            <LayoutGrid aria-hidden />{translate('expert.toMarket')}
          </Button>
        </div>
      </>}
    </div>
  </Sheet>
}
