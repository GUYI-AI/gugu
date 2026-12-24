import { useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider } from '@/i18n'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { PhoneComposerSheet } from '@/mobile/composer/PhoneComposerControls'
import { PhoneThinkingOptions } from '@/mobile/composer/PhoneThinkingOptions'
import '@/components/session-watch/create-controls-catalog'
import '@/styles/tokens.css'

const LONG = 'Thinks for longer before it answers, and checks its own work twice before it says that it is done.'
let root: Root | null = null, host: HTMLDivElement | null = null
function Fixture({ start }: { start: 'root' | 'effort' }) {
  const anchor = useRef<HTMLButtonElement>(null), [at, go] = useState(start)
  return <div data-phone-composer-controls style={{ position: 'fixed', left: 12, right: 12, bottom: 0 }}>
    <button ref={anchor}>Work</button>
    <PhoneComposerSheet open anchor={anchor} title={at} testId="sheet" onClose={() => undefined} onBack={at === 'root' ? undefined : () => go('root')}>
      {at === 'root' ? <button data-testid="drill" style={{ display: 'block', height: 300 }} onClick={() => go('effort')}>Effort</button>
        : <PhoneThinkingOptions effortOptions={{ high: { name: 'High', description: LONG } }} selectedEffort="high" onEffortChange={() => undefined} />}
    </PhoneComposerSheet>
  </div>
}
async function mount(start: 'root' | 'effort') {
  await page.viewport(390, 844)
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host)
  root.render(<LocalizationProvider><MessageProvider locale="en" translate={translateSessionMessage}><Fixture start={start} /></MessageProvider></LocalizationProvider>)
  await expect.element(page.getByTestId('sheet')).toBeVisible()
}
const height = () => document.querySelector<HTMLElement>('[data-testid="sheet"]')!.offsetHeight
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null })

it.each(['root', 'effort'] as const)('keeps the root page height one level down, opened on %s', async start => {
  await mount(start)
  if (start === 'effort') await page.getByTestId('sheet-back').click()
  await expect.element(page.getByTestId('drill')).toBeVisible()
  const before = height()
  await page.getByTestId('drill').click()
  await expect.element(page.getByRole('radio')).toBeVisible()
  expect(before).toBeGreaterThan(300)
  expect(height()).toBe(before)
})

it('shows an effort description whole, under its name', async () => {
  await mount('effort')
  const name = document.querySelector('.gg-phone-composer-choice-name')!, words = document.querySelector<HTMLElement>('.gg-phone-composer-choice-description')!
  expect(words.scrollWidth).toBeLessThanOrEqual(words.clientWidth)
  expect(words.getBoundingClientRect().top).toBeGreaterThanOrEqual(name.getBoundingClientRect().bottom - 1)
})
