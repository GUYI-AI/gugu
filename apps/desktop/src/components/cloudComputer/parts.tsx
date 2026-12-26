// 云电脑两页共用的几块:页的架子、图标、页首那一行。
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Check, ChevronLeft, Cloud } from '@/lib/icons'

/** 标题行、正文、底栏。首页(没有 `back`)不画标题:页签已经说了这是哪儿。 */
export function Page({ back, title, side, foot, narrow = true, children }: {
  back?: () => void
  title?: string
  side?: ReactNode
  foot?: ReactNode
  /** 单栏的页收成一条窄列。 */
  narrow?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('cloudComputers')
  const column = narrow ? 'mx-auto w-full max-w-[540px]' : 'w-full'
  return (
    <div className="flex flex-1 flex-col text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--fg)]" data-testid="cloud-computer-page">
      {(back || title || side) && (
        <div className="flex min-h-[52px] flex-none items-center gap-3 px-4">
          {back && <Button variant="ghost" size="sm" onClick={back}><ChevronLeft className="size-3" aria-hidden />{t('back')}</Button>}
          {title && <h1 className="m-0 text-[length:var(--font-title)] font-semibold">{title}</h1>}
          <span className="ml-auto">{side}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 px-4 pb-4"><div className={column}>{children}</div></div>
      {foot && (
        // @@@cc-foot-shadow - a phone pads its scroller's bottom, and a stuck bar stops above that padding: the shadow
        // covers the strip so nothing scrolls past underneath. A shadow, not an element: it adds no scroll height.
        <div className="sticky bottom-0 flex-none border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3 shadow-[0_48px_0_var(--bg)] in-data-page-modal:bg-[var(--sidebar)] in-data-page-modal:shadow-none">
          <div className={`${column} flex justify-end gap-2 [&>button]:min-w-[148px] max-[719px]:[&>button]:flex-1`}>{foot}</div>
        </div>
      )}
    </div>
  )
}

const ART = { row: ['size-11', 'size-6'], hero: ['size-14', 'size-7'], empty: ['size-18', 'size-9'] } as const

export function CloudArt({ size, done }: { size: keyof typeof ART; done?: boolean }) {
  const [box, icon] = ART[size]
  return (
    <span className={`relative grid flex-none place-items-center rounded-[24%] bg-[image:var(--gradient-cloud-computer)] text-[var(--color-white)] ${box}`} aria-hidden>
      <Cloud className={icon} />
      {done && (
        <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full border-2 border-[var(--card)] bg-[var(--fg)] text-[var(--card)]">
          <Check className="size-3" />
        </span>
      )}
    </span>
  )
}

export function Hero({ art, title, bad, description, control }: {
  art?: ReactNode
  title: string
  bad?: boolean
  description: ReactNode
  control?: ReactNode
}) {
  return (
    <header className="mb-5 mt-1 flex items-center gap-4">
      {art ?? <CloudArt size="hero" />}
      <div className="min-w-0 flex-1">
        <h2 className={`m-0 text-[length:var(--font-title)] font-semibold ${bad ? 'text-[var(--danger-fg)]' : ''}`}>{title}</h2>
        <p className="m-0 text-[var(--text-secondary)]">{description}</p>
      </div>
      {control}
    </header>
  )
}
