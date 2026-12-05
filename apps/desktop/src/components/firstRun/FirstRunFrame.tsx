import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { platform } from '../../platform'

// 全屏步骤的顺序(规范 4.1):每页顶上写「n / N」,N 只数这台设备真会走的页。
// 没有「认识咕咕」那一步(owner 11-12):助理是 App,认识它在 App 里;开通也从 App 自己的介绍页开始。
export type FirstRunStep = 'profile' | 'harness' | 'terminal' | 'tourChoice'
// 桌面端最后一页问一次要不要看功能栏导览(规范 4.1:由人自己选择开始);导览只有桌面端有。手机只有资料那一页。
export const FIRST_RUN_STEPS: readonly FirstRunStep[] = platform.kind === 'electron' ? ['profile', 'harness', 'terminal', 'tourChoice'] : ['profile']

/**
 * 首次引导每一页共用的外框(owner、俊杰 12-05 认的稿):桌面端一张铺满窗口的卡片(四边各留 8,mac 顶上先让出红绿灯),
 * 里面一列 600 宽、左对齐;页码、标题、一句说明、底部一行按钮每页都由这里画在同一个位置,换页只换中间(children)。
 * 手机只有资料一页,还是居中的小卡片(first-run-onboarding.css 按 data-layout 分)。
 * `aside`:标题右边那一格(资料页的头像);`footerStart` / `footerEnd`:底部一行的左、右。
 */
export function FirstRunFrame({ step, title, sub, aside, footerStart, footerEnd, children }: {
  step?: FirstRunStep
  title: ReactNode
  sub?: ReactNode
  aside?: ReactNode
  footerStart?: ReactNode
  footerEnd?: ReactNode
  children?: ReactNode
}) {
  const { t } = useTranslation('main')
  // 只有一页(手机)就不写「1 / 1」。
  const counted = step !== undefined && FIRST_RUN_STEPS.length > 1
  return (
    <section className="first-run-frame" data-layout={platform.kind === 'electron' ? 'window' : 'card'} data-testid="first-run-frame">
      <div className="first-run-column">
        <header className="first-run-head">
          <div className="first-run-head-text">
            {counted ? <p className="first-run-step-count" data-testid="first-run-step-count">{t('firstRun.stepCount', { current: FIRST_RUN_STEPS.indexOf(step) + 1, total: FIRST_RUN_STEPS.length })}</p> : null}
            <h1 className="ta-onb-title">{title}</h1>
            {sub ? <p className="ta-onb-sub">{sub}</p> : null}
          </div>
          {aside ? <div className="first-run-aside">{aside}</div> : null}
        </header>
        <div className="first-run-body">{children}</div>
        <footer className="first-run-foot">
          <div className="first-run-foot-start">{footerStart}</div>
          <div className="first-run-foot-end">{footerEnd}</div>
        </footer>
      </div>
    </section>
  )
}
