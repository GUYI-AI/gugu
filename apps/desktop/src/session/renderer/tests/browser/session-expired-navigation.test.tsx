import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import type {} from '@vitest/browser-playwright'
import { SessionExpiredNotice } from '@/components/SessionExpiredNotice'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { ModalBack } from '@/components/ui/ModalClose'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'

const state = vi.hoisted(() => ({ blocked: true }))
vi.mock('@/hooks/useSessionWriteBlocked', () => ({ useSessionWriteBlocked: () => state.blocked }))
let root: Root, host: HTMLDivElement
beforeEach(() => { state.blocked = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => {
  root.unmount(); host.remove()
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
})

for (const width of [390, 1180]) {
  for (const safeTop of [0, 44]) {
  it(`phone width ${width}, safe area ${safeTop}: the sign-in state leaves the real back control visible and clickable`, async () => {
    await page.viewport(width, 700)
    await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: safeTop } })
    await i18n.changeLanguage('en-US')
    expect(i18n.t('shell.sessionExpired.title', { ns: 'main' })).not.toBe('shell.sessionExpired.title')
    const back = vi.fn()
    const scene = () => <PhoneViewportShell mobile data-ta-scope="" style={{ position: 'fixed', left: 0, width: '100vw', display: 'flex', flexDirection: 'column', paddingTop: 'env(safe-area-inset-top)' }}>
      <SessionExpiredNotice mobile />
      <Pane paneRole="detail" mobile>
        <PaneHeader mobile title="Account" leading={<ModalBack label="Back to Me" onBack={back} />} />
        <div>Account settings remain available</div>
      </Pane>
    </PhoneViewportShell>
    flushSync(() => root.render(scene()))
    const banner = host.querySelector<HTMLElement>('[role="alert"]')!
    const header = host.querySelector<HTMLElement>('[data-slot="pane-header"]')!
    const button = page.getByRole('button', { name: 'Back to Me' })
    const element = button.element() as HTMLElement
    expect(banner.getBoundingClientRect().height).toBeGreaterThan(20)
    expect(element.getBoundingClientRect().height).toBeGreaterThan(20)
    expect(banner.getBoundingClientRect().top).toBe(safeTop)
    expect(header.getBoundingClientRect().top).toBe(banner.getBoundingClientRect().bottom)
    expect(element.getBoundingClientRect().top).toBeGreaterThanOrEqual(banner.getBoundingClientRect().bottom)
    const bounds = element.getBoundingClientRect()
    expect(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.closest('button')).toBe(element)
    await button.click()
    expect(back).toHaveBeenCalledOnce()
    console.info('banner geometry', { width, safeTop, bannerTop: banner.getBoundingClientRect().top, bannerBottom: banner.getBoundingClientRect().bottom, headerTop: header.getBoundingClientRect().top })
    await page.screenshot({ path: `__screenshots__/auth-banner-phone-${width}-safe-${safeTop}.png` })
    state.blocked = false
    flushSync(() => root.render(scene()))
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(header.getBoundingClientRect().top).toBe(safeTop)
    await page.screenshot({ path: `__screenshots__/auth-banner-recovered-phone-${width}-safe-${safeTop}.png` })
  })
  }
}
