import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cn } from '@/lib/cn'
import { Check, Plus } from '@/lib/icons'
import { menuButtonRowClassName, menuRowIconClassName, menuRowLabelClassName, menuRowTrailingClassName } from '@/components/ui/Menu'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { SpaceMark } from './MeMenu'
import { useEndedSpaceWords, useSpaceRows, useSpaceSwitch } from './spaceRowHooks'
import { MeSpaceDialogs, type SpaceDialog } from './MeSpaceDialogs'

/**
 * 「切换账号」 on the account settings page, where this device keeps several accounts signed in (@@@spaces): every one of
 * them, the shown one ticked, then signing in another. No one is signed out on the way.
 */
export function SwitchAccountSheet({ shownId, onClose }: { shownId: string; onClose: () => void }) {
  const { t } = useTranslation('main')
  const rows = useSpaceRows(shownId)
  const ended = useEndedSpaceWords()
  const [dialog, setDialog] = useState<SpaceDialog | null>(null)
  const switchTo = useSpaceSwitch(space => setDialog({ kind: 'sign-in', space }))
  if (dialog) return <MeSpaceDialogs dialog={dialog} onClose={onClose} />
  const row = (key: string, icon: ReactNode, label: ReactNode, onClick: () => void, shown = false) =>
    <ButtonPrimitive key={key} type="button" className={cn('gg-me-row', menuButtonRowClassName)} aria-current={shown || undefined}
      data-testid="switch-account-row" data-account={key} onClick={onClick}>
      <span className={menuRowIconClassName}>{icon}</span>
      <span className={menuRowLabelClassName}>{label}</span>
      {shown && <span className={menuRowTrailingClassName}><Check size={18} aria-hidden="true" /></span>}
    </ButtonPrimitive>
  return <Sheet mobileFitContent onClose={onClose} ariaLabel={t('shell.spaceSwitch')} zIndex="var(--z-settings-modal)">
    <PhoneBottomSheetHeader title={t('shell.spaceSwitch')} onClose={onClose} />
    <div className="px-2 pb-6">
      {rows.map(({ space, title, subtitle, elsewhere }) => row(space.accountId, <SpaceMark space={space} />,
        <span className="gg-me-two-lines"><span>{title}</span><span className="gg-me-hint">{elsewhere ? subtitle : ended(space) ?? space.email}</span></span>,
        () => { if (space.accountId === shownId) onClose(); else switchTo(space) }, space.accountId === shownId))}
      {row('another', <Plus size={22} />, t('shell.spaceSignInAnother'), () => setDialog({ kind: 'another' }))}
    </div>
  </Sheet>
}
