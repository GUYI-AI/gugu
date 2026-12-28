import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useState } from 'react'
import { cn } from '@/lib/cn'
import { Button } from '../ui/Button'
import { Sheet } from '../ui/Sheet'
import './contacts-letter-picker.css'
import { useTranslation } from 'react-i18next'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('')

/** The directory keeps an index beside each list. The phone's member picker uses a sheet instead. */
export function ContactsAzIndex({ mobile, present, onPick, inline, current }: {
  mobile: boolean; inline?: boolean; current?: string; present: Set<string>; onPick: (letter: string) => void
}) {
  if (mobile && !inline) return <ContactsLetterPicker present={present} onPick={onPick} />
  const letters = inline ? LETTERS.filter(letter => present.has(letter)) : LETTERS
  return <div className={cn('flex flex-col items-center justify-center', !inline && 'pointer-events-none absolute inset-y-3 right-1 w-4')}>
    {letters.map(letter => {
      const has = present.has(letter)
      return <Button variant="ghost" size="sm" key={letter} onClick={() => onPick(letter)} disabled={!has}
        aria-current={letter === current ? 'location' : undefined}
        className={cn('!p-0', mobile ? '!h-6 !min-h-6 !w-6' : inline ? 'gg-directory-jump' : '!min-h-[13px] !w-[15px] text-[9px]', has ? 'pointer-events-auto text-[var(--muted-fg)]' : 'pointer-events-none text-[var(--faint-fg)]')}>
        {letter}
      </Button>
    })}
  </div>
}

/** A touch-sized index replaces 27 tiny hit targets, without changing contact ordering. */
function ContactsLetterPicker({ present, onPick }: { present: Set<string>; onPick: (letter: string) => void }) {
  const { t } = useTranslation('contacts')
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="lg" variant="secondary" className="gg-contacts-letter-trigger" aria-label={t('panel.jumpToLetter')} onClick={() => setOpen(true)}>A–Z</Button>
      {open && <Sheet onClose={() => setOpen(false)} ariaLabel={t('panel.jumpToLetter')} mobileFitContent>
        <div className="gg-contacts-letter-picker">
          <PhoneBottomSheetHeader title={t('panel.jumpToLetter')} onClose={() => setOpen(false)} />
          <div className="gg-contacts-letter-grid">
            {LETTERS.map((letter) => <Button key={letter} size="lg" variant="ghost" disabled={!present.has(letter)} onClick={() => { onPick(letter); setOpen(false) }}>{letter}</Button>)}
          </div>
        </div>
      </Sheet>}
    </>
  )
}
