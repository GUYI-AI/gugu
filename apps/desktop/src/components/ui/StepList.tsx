import type { ReactNode } from 'react'
import { Check, Circle, X } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'

// 几步走到哪了(添加一台机器、云电脑交付):每步一个记号、一个名字,下面写此刻在做什么。
// 色只说状态(design.md):正在跑的那一步是 live 蓝,做完的是墨色勾,失败是 destructive 红;
// ❌ 做完再上一层绿 —— chrome is ink,一列绿勾是装饰色。

export type StepListItem = {
  id: string
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'
  label: ReactNode
  /** 这一步下面的几行。 */
  children?: ReactNode
}

const faint = 'text-[var(--faint-fg)]'

/** `cancelled`:人自己停下的,那一步的叉不标红。 */
function StepIcon({ status, cancelled }: { status: StepListItem['status']; cancelled: boolean }) {
  if (status === 'running') return <LoadingIndicator size="inline" className="text-live" />
  if (status === 'done') return <Check aria-hidden className="size-4 text-[var(--fg)]" />
  if (status === 'skipped') return <Check aria-hidden className={cn('size-4', faint)} />
  if (status === 'failed') return <X aria-hidden className={cn('size-4', cancelled ? 'text-[var(--muted-fg)]' : 'text-[var(--danger-fg)]')} />
  return <Circle aria-hidden className={cn('size-4', faint)} />
}

export function StepList({ steps, cancelled = false }: { steps: StepListItem[]; cancelled?: boolean }) {
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-live="polite">
      {steps.map((step) => (
        <li key={step.id} className="flex items-start gap-2" data-step={step.id} data-status={step.status}>
          {/* One cell for every mark, as wide as the running one: a label stays where it is as its step starts and ends. */}
          <span className="flex h-[21px] w-5 shrink-0 items-center justify-center"><StepIcon status={step.status} cancelled={cancelled} /></span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className={cn('text-[length:var(--font-body)] leading-[1.5]', step.status === 'pending' ? 'text-[var(--muted-fg)]' : 'text-[var(--fg)]', step.status === 'failed' && !cancelled && 'font-semibold')}>
              {step.label}
            </div>
            {step.children}
          </div>
        </li>
      ))}
    </ol>
  )
}
