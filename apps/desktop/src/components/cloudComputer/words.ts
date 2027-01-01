// 云电脑两页共用的写法:配置的名字、日期、小时数,和「办一件事」时的忙与错。
import { useState } from 'react'
import { CloudComputerError } from '@gugu/core/cloud/cloudComputer'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useToast } from '@/components/toastContext'
import { formatCalendarDay, formatDate } from '@/i18n/format'
import type { CloudComputerSpec } from '@/lib/billing/myCloudComputer'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'

const log = rendererLogger('cloud-computer/pane')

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

/** 说到几点的那种(试用按小时算)。 */
export function moment(value: string): string {
  return formatCalendarDay(value, { withTime: true })
}

/** 小时和积分都写到一位小数。 */
export function tenth(value: number): string {
  return String(Math.round(value * 10) / 10)
}

/** 管家拒绝时带的那句是中文:按它的码说界面语言的话,认不得的码说一句通用的。别的错照常。 */
export function cloudComputerErrorText(t: TFunction<'cloudComputers'>, error: unknown): string {
  if (!(error instanceof CloudComputerError)) return messageForUser(error)
  return t([`errors.${error.code}`, 'errors.other'] as never) as string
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
        toast(t('actionFailed'), 'error', cloudComputerErrorText(t, error))
      })
      .finally(() => setBusy(false))
  }
  return { busy, run }
}
