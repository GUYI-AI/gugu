import { useTranslation } from 'react-i18next'
import { useState, type ReactNode } from 'react'
import { edition } from '@gugu/edition/renderer'
import { ListRow } from '@/components/ui/ListRow'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneSheetHandle } from '@/mobile/PhoneSheetHandle'
import { ArrowLeftRight, ChevronDown, ChevronRight, Plus } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { spaces } from '@/features/accounts/spaces'
import { MeCreateOrJoin, SpaceMark } from './MeMenu'
import { useDescribeShownSpace, useOtherSpaces, useSpaceSwitch } from './spaceRowHooks'
import { MeSpaceDialogs, type SpaceDialog } from './MeSpaceDialogs'

function Row({ icon, title, subtitle, testId, account, onClick, expanded }: { expanded?: boolean; icon: ReactNode; title: string; subtitle?: string | null; testId: string; account?: string; onClick: () => void }) {
  const Arrow = expanded ? ChevronDown : ChevronRight
  return <ListRow data-testid={testId} aria-expanded={expanded} data-account={account} className="gg-settings-nav-item" role="button" tabIndex={0} mobile leading={icon} title={title}
    subtitle={subtitle ?? undefined} meta={<Arrow size={16} aria-hidden="true" className="text-[var(--faint-fg)]" />} onClick={onClick}
    onKeyDown={(event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      onClick()
    }} />
}

/**
 * The phone's 「我的」 rows for my other spaces (the desktop's are in my menu, MeMenu @@@me-spaces): one per other account
 * signed in here, a tap shows it (@@@phone-sign-ins), then what the edition offers to create or join.
 */
export function PhoneSpaceRows() {
  const { user } = useAuth()
  const { t } = useTranslation('main')
  const Group = edition.account.useManaged() && edition.me.SpaceGroup
  const joinOptions = edition.me.useJoinOptions()
  const available = spaces.available()
  const others = useOtherSpaces(available ? user?.id ?? null : null)
  const [choosing, setChoosing] = useState(false)
  const [dialog, setDialog] = useState<SpaceDialog | null>(null)
  const switchTo = useSpaceSwitch(space => setDialog({ kind: 'sign-in', space }))
  if (!available) return null
  const items = others.map(({ space, title, subtitle }) => ({
    id: space.accountId, title,
    row: (onClick: () => void) => <Row key={space.accountId} icon={<span className="gg-settings-nav-space-mark"><SpaceMark space={space} /></span>}
      title={title} subtitle={subtitle} testId="settings-nav-space" account={space.accountId} onClick={onClick} />,
    select: () => switchTo(space),
  }))
  return <>
    {Group && items.length ? <Group key={user?.id} phone rows={items} busyCount={async () => null}
      trigger={(open, toggle) => <Row icon={<ArrowLeftRight size={15} />} title={t('shell.spaceSwitch')}
        testId="settings-nav-switch" expanded={open} onClick={toggle} />} />
      : items.map(item => item.row(item.select))}
    {joinOptions && <Row icon={<Plus size={15} />} title={joinOptions.label} testId="settings-nav-create-or-join" onClick={() => setChoosing(true)} />}
    {choosing && joinOptions && <Sheet mobileFitContent onClose={() => setChoosing(false)} ariaLabel={joinOptions.label} zIndex="var(--z-settings-modal)">
      <PhoneSheetHandle onDismiss={() => setChoosing(false)} />
      <div className="px-2 pb-6">
        <MeCreateOrJoin options={joinOptions} onBack={() => setChoosing(false)} onPick={kind => { setChoosing(false); setDialog({ kind }) }} />
      </div>
    </Sheet>}
    {dialog && <MeSpaceDialogs dialog={dialog} onClose={() => setDialog(null)} />}
  </>
}

/** The shown account says what it is as soon as it is up, for its row after a switch (on the desktop my menu does it). */
export function PhoneShownSpace(): null {
  const { user } = useAuth()
  useDescribeShownSpace(spaces.available() ? user?.id ?? null : null)
  return null
}
