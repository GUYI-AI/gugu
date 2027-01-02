import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { BotCreateDialog } from '@/components/chat/BotPages'
import { WebhookDialog } from '@/components/chat/GroupWebhookPages'
import { Sheet } from '@/components/ui/Sheet'
import { pressBack } from '@/components/ui/sheetStack'
import { clickElement, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

let h: ReturnType<typeof createReactHarness>
afterEach(() => h.cleanup())

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

it('creates with the name, bio and drawn face of the shared creation head', async () => {
  const create = vi.fn(async () => null)
  h = createReactHarness()
  await renderWithAppProviders(h, <BotCreateDialog create={create} error={null} initial={{ name: 'Muse', origin: 'Muse' }}
    onClose={() => {}} onCreated={() => {}} />)
  await page.getByTestId('creation-bio').fill('Sums up the news')
  await clickElement(byId('group-bot-create-submit')!)
  await until('asked to create', () => create.mock.calls.length === 1)
  expect(create).toHaveBeenCalledWith({ name: 'Muse', origin: 'Muse', bio: 'Sums up the news', avatar: expect.any(File) })
})

it('closes on a press beside it when it was opened inside a page modal', async () => {
  const onClose = vi.fn(), closePage = vi.fn()
  h = createReactHarness()
  await page.viewport(1280, 900)
  await renderWithAppProviders(h, <Sheet onClose={closePage} desktopWidth="1080px" desktopHeight="760px" zIndex="var(--z-settings)">
    <BotCreateDialog create={vi.fn()} error={null} onClose={onClose} onCreated={() => {}} />
  </Sheet>)
  await until('both open', () => !!byId('group-bot-create'))
  expect(document.querySelectorAll('[data-slot="dialog-overlay"]')).toHaveLength(1)
  // A pointer press over the page modal's own area, clear of the dialog, on whatever is on top there.
  await act(async () => { await page.elementLocator(document.body).click({ position: { x: 140, y: 450 } }) })
  await until('dialog closed', () => onClose.mock.calls.length === 1)
  expect(closePage).not.toHaveBeenCalled()
})

it('leaves other nested dialogs without a backdrop, so a stray press drops nothing under way', async () => {
  h = createReactHarness()
  await renderWithAppProviders(h, <Sheet onClose={() => {}}>
    <WebhookDialog testId="under-way" title="Signing in" actions={null} onClose={() => {}} />
  </Sheet>)
  await until('open', () => !!byId('under-way'))
  expect(document.querySelectorAll('[data-slot="dialog-overlay"]')).toHaveLength(0)
})

it('stays while the creation is out, so it cannot be asked twice, and closes again once it failed', async () => {
  let fail = () => {}
  const create = vi.fn(() => new Promise<null>((resolve) => { fail = () => resolve(null) }))
  const onClose = vi.fn()
  h = createReactHarness()
  await page.viewport(1280, 900)
  await renderWithAppProviders(h, <Sheet onClose={() => {}} desktopWidth="1080px" desktopHeight="760px" zIndex="var(--z-settings)">
    <BotCreateDialog create={create} error={null} onClose={onClose} onCreated={() => {}} />
  </Sheet>)
  await until('open', () => !!byId('group-bot-create'))
  await clickElement(byId('group-bot-create-submit')!)
  await until('asked to create', () => create.mock.calls.length === 1)
  const beside = () => act(async () => { await page.elementLocator(document.body).click({ position: { x: 140, y: 450 } }) })
  await beside()
  await act(async () => { await userEvent.keyboard('{Escape}') })
  await act(async () => { pressBack() })
  expect(onClose).not.toHaveBeenCalled()
  await act(async () => { fail() })
  await beside()
  await until('dialog closed', () => onClose.mock.calls.length === 1)
})
