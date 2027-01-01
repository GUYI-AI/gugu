import { mountComposerBandFrame } from '../../../../../../../tests/fixtures/composer-band-scroll/mount'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import { ScheduledBand, type FrameOptions } from '../../../../../../../tests/fixtures/composer-band-scroll/frame'

let fixture: ReturnType<typeof mountComposerBandFrame> | undefined
let host: HTMLDivElement | undefined
afterEach(() => { fixture?.dispose(); host?.remove(); fixture = undefined; host = undefined })

async function mount(options: FrameOptions) {
  await page.viewport(900, 720)
  host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'position:fixed;top:80px;left:80px;width:640px'
  fixture = mountComposerBandFrame(host, options)
  await until('actual recovery button and composer mounted', () => !!host?.querySelector('[data-slot="aui-thread-scroll-to-bottom"] button') && !!host?.querySelector('[data-slot="composer-bar"]'))
  await untilStable('composer geometry settled', () => [...host!.querySelectorAll('[data-slot="composer"], [data-slot="aui-thread-scroll-to-bottom"]')].map(element => element.getBoundingClientRect().top))
  return host.querySelector<HTMLButtonElement>('[data-slot="aui-thread-scroll-to-bottom"] button')!
}

it.each(['none', 'schedule', 'queued'] as const)('keeps the whole recovery button reachable above %s', async kind => {
  const onScrollToBottom = vi.fn()
  const button = await mount({ scheduled: kind === 'schedule', band: kind === 'schedule' ? <ScheduledBand /> : undefined,
    composerProps: kind === 'queued' ? { isWorking: true, queuedPrompts: [{ id: 'fixture-queued', text: 'Controlled queued input', origin: 'typed' }], onEditQueuedPrompt: () => {}, onDeleteQueuedPrompt: () => {}, onReorderQueuedPrompts: () => {}, onSendQueuedPromptNow: () => {} } : undefined,
    onScrollToBottom })
  const rect = button.getBoundingClientRect()
  const composer = host!.querySelector('[data-slot="composer"]')!.getBoundingClientRect()
  const band = host!.querySelector(kind === 'schedule' ? '[data-composer-band]' : '[data-slot="composer-queued-prompts"]')
  if (band) expect(rect.bottom, 'the button must not cover the top band or its text').toBeLessThanOrEqual(band.getBoundingClientRect().top + 1)
  else expect(rect.bottom - composer.top, 'without a band keep the existing half overlap').toBeCloseTo(rect.height / 2, 0)
  for (const fraction of [.15, .5, .85]) {
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height * fraction)
    expect(hit && button.contains(hit), `the whole button must receive pointer input at ${fraction}`).toBe(true)
  }
  await page.getByRole('button', { name: 'Return to bottom', exact: true }).click()
  expect(onScrollToBottom).toHaveBeenCalledOnce()
})


it.each([
  { width: 640, theme: 'dark' as const },
  { width: 360, theme: 'light' as const },
  { width: 360, theme: 'dark' as const },
])('clears the stacked bands at $width px in $theme', async ({ width, theme }) => {
  const onScrollToBottom = vi.fn()
  await mount({ theme, scheduled: true, phone: width < 400, band: <ScheduledBand />,
    composerProps: { isWorking: true, queuedPrompts: [{ id: 'controlled', text: 'Controlled queued input', origin: 'typed' }],
      onEditQueuedPrompt: () => {}, onDeleteQueuedPrompt: () => {}, onReorderQueuedPrompts: () => {}, onSendQueuedPromptNow: () => {} }, onScrollToBottom })
  host!.style.width = `${width}px`
  await untilStable('stacked bands resized', () => host!.querySelector('[data-composer-band]')!.getBoundingClientRect().top)
  const button = host!.querySelector<HTMLButtonElement>('button.aui-thread-scroll-to-bottom')!
  const rect = button.getBoundingClientRect()
  const band = host!.querySelector('[data-composer-band]')!.getBoundingClientRect()
  expect(rect.bottom).toBeLessThanOrEqual(band.top + 1)
  expect(button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 1))).toBe(true)
  await page.getByRole('button', { name: 'Return to bottom', exact: true }).click()
  expect(onScrollToBottom).toHaveBeenCalledOnce()
})

it('tracks the first band appearing and disappearing across the two portals', async () => {
  await mount({})
  const read = () => host!.querySelector('button.aui-thread-scroll-to-bottom')!.getBoundingClientRect()
  const initial = read()
  fixture!.render({ scheduled: true, band: <ScheduledBand /> })
  await until('scheduled tray appears', () => !!host!.querySelector('[data-composer-band]'))
  await untilStable('scheduled tray painted', () => read().top)
  expect(read().bottom).toBeLessThanOrEqual(host!.querySelector('[data-composer-band]')!.getBoundingClientRect().top + 1)
  fixture!.render({})
  await until('scheduled tray disappears', () => !host!.querySelector('[data-composer-band]'))
  await untilStable('plain composer painted', () => read().top)
  expect(read().bottom).toBeCloseTo(initial.bottom, 0)
})

it('keeps the at-bottom control mounted, disabled and invisible', async () => {
  const button = await mount({ scheduled: true, band: <ScheduledBand />, atBottom: true })
  expect(button.disabled).toBe(true)
  expect(getComputedStyle(button).visibility).toBe('hidden')
})

it.each([
  { width: 320, scheduled: true, phone: true, syncLabel: 'Syncing messages…' },
  { width: 900, scheduled: true, phone: false, syncLabel: 'Syncing messages…' },
  { width: 360, scheduled: true, phone: false, syncLabel: '正在同步消息…' },
  { width: 360, scheduled: false, phone: false, syncLabel: 'Syncing messages…' },
  { width: 360, scheduled: false, phone: true, syncLabel: 'Syncing messages…' },
])('keeps sync feedback stationary and clear of the return button at $width px (schedule=$scheduled, phone=$phone)', async ({ width, scheduled, phone, syncLabel }) => {
  const onScrollToBottom = vi.fn()
  const options = { scheduled, phone, band: scheduled ? <ScheduledBand /> : undefined, onScrollToBottom }
  const button = await mount(options)
  host!.style.cssText = `position:fixed;top:80px;left:0;width:${width}px`
  const read = () => button.getBoundingClientRect()
  const composer = () => host!.querySelector('[data-slot="composer"]')!.getBoundingClientRect()
  const top = () => host!.querySelector('[data-composer-band]')?.getBoundingClientRect().top ?? composer().top
  await untilStable('composer resized', () => [read().left, read().top, top()])
  const initial = read(), initialTop = top()
  const status = () => host!.querySelector<HTMLElement>('[data-testid="session-history-sync"]')
  fixture!.render({ ...options, syncLabel })
  await until('sync status appeared', () => status()?.textContent === syncLabel)
  await untilStable('status settled', () => [status()!.getBoundingClientRect().bottom, read().top])
  expect(status()!.getAttribute('role')).toBe('status')
  const syncing = status()!.getBoundingClientRect()
  expect(syncing.left - read().right).toBeGreaterThanOrEqual(8)
  expect(syncing.right).toBeLessThanOrEqual(host!.getBoundingClientRect().right)
  expect(status()!.scrollWidth).toBeLessThanOrEqual(status()!.clientWidth)
  if (scheduled || phone) expect(top() - read().bottom).toBeGreaterThanOrEqual(8)
  expect(button.contains(document.elementFromPoint(read().left + read().width / 2, read().bottom - 1))).toBe(true)
  expect(read().left).toBeCloseTo(initial.left, 0)
  expect(read().top).toBeCloseTo(initial.top, 0)
  expect(top()).toBeCloseTo(initialTop, 0)
  await page.getByRole('button', { name: 'Return to bottom', exact: true }).click()
  expect(onScrollToBottom).toHaveBeenCalledOnce()
  fixture!.render({ ...options, syncLabel, atBottom: true })
  await until('return button disabled', () => button.disabled)
  expect(status()!.getBoundingClientRect().top).toBeCloseTo(syncing.top, 0)
  expect(status()!.getBoundingClientRect().left).toBeCloseTo(syncing.left, 0)
  expect(status()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(top())
  expect(top() - status()!.getBoundingClientRect().bottom).toBeLessThan(initial.height)
  fixture!.render(options)
  await until('status gone and return button enabled', () => !status() && !button.disabled)
  expect(read().top).toBeCloseTo(initial.top, 0)
  expect(top()).toBeCloseTo(initialTop, 0)
})
