import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished } from 'vitest'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@/styles/tokens.css'
import '@renderer/index.css'

it('settles notice height in one layout, without intermediate composer heights', () => {
  const host = document.createElement('div')
  host.className = 'gugu-skin'
  document.body.appendChild(host)
  const root = createRoot(host)
  onTestFinished(() => { root.unmount(); host.remove() })
  const show = (visible: boolean) => flushSync(() => root.render(
    <SessionLocalizationProvider>
      <ChatComposer onSubmit={() => {}} notice={visible ? { variant: 'info', message: 'Pending notice' } : undefined} />
    </SessionLocalizationProvider>
  ))
  show(true)
  const band = host.querySelector<HTMLElement>('[data-composer-top-band="notice"]')!
  const height = band.offsetHeight
  expect(height).toBeGreaterThan(0)
  for (const visible of [false, true]) {
    show(visible)
    const animations = band.getAnimations()
    for (const animation of animations) {
      animation.pause()
      animation.currentTime = Number(animation.effect!.getTiming().duration) / 2
    }
    expect(band.offsetHeight).toBe(visible ? height : 0)
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      expect(Number(getComputedStyle(band).opacity)).toBeGreaterThan(0)
      expect(Number(getComputedStyle(band).opacity)).toBeLessThan(1)
    }
    for (const animation of animations) animation.finish()
    expect(band.offsetHeight).toBe(visible ? height : 0)
  }
})
