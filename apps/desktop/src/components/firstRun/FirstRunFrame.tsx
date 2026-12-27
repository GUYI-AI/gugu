import type { ReactNode } from 'react'
import { platform } from '../../platform'

/** 进主界面之前唯一会停下来的一页(记不上「走完」时):标题、原因、一个按钮。 */
export function FirstRunFrame({ title, sub, action }: { title: ReactNode; sub: ReactNode; action: ReactNode }) {
  return (
    <section className="first-run-frame" data-layout={platform.kind === 'electron' ? 'window' : 'card'} data-testid="first-run-frame">
      <div className="first-run-column">
        <header className="first-run-head">
          <h1 className="ta-onb-title">{title}</h1>
          <p className="ta-onb-sub">{sub}</p>
        </header>
        <footer className="first-run-foot">{action}</footer>
      </div>
    </section>
  )
}
