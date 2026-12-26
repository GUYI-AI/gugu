// 云电脑两页共用的几样:页的架子、图标、配置的名字、日期,和「办一件事」时的忙与错。
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/toastContext'
import { formatDate } from '@/i18n/format'
import { Check, ChevronLeft, Cloud } from '@/lib/icons'
import type { CloudComputerSpec } from '@/lib/billing/myCloudComputer'
import { messageForUser } from '@/lib/userFacingError'
import { rendererLogger } from '@/lib/log'

const log = rendererLogger('cloud-computer/pane')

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
    <div className="flex min-h-full flex-1 flex-col text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--fg)]" data-testid="cloud-computer-page">
      {(back || title || side) && (
        <div className="flex min-h-[52px] flex-none items-center gap-3 px-4">
          {back && <Button variant="ghost" size="sm" onClick={back}><ChevronLeft className="size-3" aria-hidden />{t('back')}</Button>}
          {title && <h1 className="m-0 text-[length:var(--font-title)] font-semibold">{title}</h1>}
          <span className="ml-auto">{side}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 px-4 pb-4"><div className={column}>{children}</div></div>
      {foot && (
        <div className="sticky bottom-0 flex-none border-t border-[var(--border)] bg-[var(--card)] px-4 py-3">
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

export function usePlanWords() {
  const { t } = useTranslation('cloudComputers')
  return {
    // 库里新加的配置没有写名字时,照它的代号说。
    name: (planId: string) => t(`plan.${planId}.name`, { defaultValue: planId }),
    fit: (planId: string) => t(`plan.${planId}.fit`, { defaultValue: '' }),
    spec: (spec: CloudComputerSpec) => t('spec', { cores: spec.cpuCores, memory: spec.memoryGb, disk: spec.diskGb }),
  }
}

export function day(value: string): string {
  return formatDate(value, { month: 'short', day: 'numeric' })
}

/** 小时和积分都写到一位小数。 */
export function tenth(value: number): string {
  return String(Math.round(value * 10) / 10)
}

/** 办一件要等回话的事:办着的时候按钮灰掉,没办成说一句为什么。 */
export function useAction(): { busy: boolean; run: (action: () => Promise<unknown>) => void } {
  const { t } = useTranslation('cloudComputers')
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const run = (action: () => Promise<unknown>) => {
    setBusy(true)
    void action()
      .catch((error: unknown) => {
        log.warn({ error }, 'cloud computer action failed')
        toast(t('actionFailed'), 'error', messageForUser(error))
      })
      .finally(() => setBusy(false))
  }
  return { busy, run }
}
