// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentDmWebhookPages } from '../../../../apps/desktop/src/components/chat/AgentDmWebhookPages'
import { ContentMenu } from '../../../../apps/desktop/src/components/ContentMenu'
import { DeviceActionsPage } from '../../../../apps/desktop/src/components/settings/DeviceActionsPage'
import { ModalBack } from '../../../../apps/desktop/src/components/ui/ModalClose'
import { SignupConsentStep } from '../../../../apps/desktop/src/pages/login/SignupConsentStep'
import { Dialog, DialogContent, DialogTitle } from '../../../../apps/desktop/src/session/renderer/lib/ui/dialog'
import { pressSystemBack } from '../../../support/systemBack'
import { clickElement, createReactHarness, device, renderWithAppProviders } from '../../../support/testHarness'

// Every page that draws its own way back on a phone is reached by the Android back key too: unclaimed, that key exits the app.
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/hooks/useMobileShell')>(),
  useMobileShell: () => true,
}))
vi.mock('../../../../apps/desktop/src/components/chat/useGroupWebhooks', () => ({
  useGroupWebhooks: () => ({ hooks: [], error: null }),
}))

let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => h.cleanup())

it('a page header\'s ModalBack (a device\'s page under 伙伴) takes the key', async () => {
  const back = vi.fn()
  await renderWithAppProviders(h, <ModalBack label="Back" onBack={back} />)
  expect(await pressSystemBack()).toBe(true)
  expect(back).toHaveBeenCalledOnce()
})

it('a device\'s actions page goes back to the device list', async () => {
  const back = vi.fn()
  await renderWithAppProviders(h, <DeviceActionsPage device={device('d-studio', [], { label: 'Studio' })} isThisDevice={false} onBack={back} />, { contacts: {} })
  expect(await pressSystemBack()).toBe(true)
  expect(back).toHaveBeenCalledOnce()
})

it('the webhook list of a private chat goes back to its details', async () => {
  const back = vi.fn()
  await renderWithAppProviders(h, <AgentDmWebhookPages chatId="dm" agentName="Agent" onBack={back} />)
  expect(await pressSystemBack()).toBe(true)
  expect(back).toHaveBeenCalledOnce()
})

it('the registration notice goes back to sign-in', async () => {
  const back = vi.fn()
  await renderWithAppProviders(h, <SignupConsentStep language="zh" adapter={{ enabled: true, documentVersion: () => 'v', accept: vi.fn() }} onAccepted={vi.fn()} onBack={back} />)
  expect(await pressSystemBack()).toBe(true)
  expect(back).toHaveBeenCalledOnce()
})

it('a phone menu\'s nested level goes up one level and the menu stays open', async () => {
  const close = vi.fn()
  await renderWithAppProviders(h, <ContentMenu onClose={close} onAction={vi.fn()} menu={{
    requestId: 'r', x: 10, y: 10, items: [{ id: 'insert', label: 'Insert', items: [{ id: 'table', label: 'Table' }, { id: 'quote', label: 'Quote' }] }, { id: 'delete', label: 'Delete' }],
  }} />)
  const row = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === label)
  await vi.waitFor(() => expect(row('Insert')).toBeDefined())
  await clickElement(row('Insert')!)
  await vi.waitFor(() => expect(row('Table')).toBeDefined())
  expect(await pressSystemBack()).toBe(true)
  await vi.waitFor(() => expect(row('Table')).toBeUndefined())
  expect(row('Insert')).toBeDefined()
  expect(close).not.toHaveBeenCalled()
  // The top level has no back row left: the next press is the menu's own, and closes it.
  await act(async () => {})
  expect(await pressSystemBack()).toBe(true)
  expect(close).toHaveBeenCalledOnce()
})

it('a dialog over a phone page (Settings → Model) closes itself and leaves the page under it', async () => {
  const changed = vi.fn()
  await renderWithAppProviders(h, <Dialog open onOpenChange={changed}><DialogContent><DialogTitle>Models</DialogTitle></DialogContent></Dialog>)
  expect(await pressSystemBack()).toBe(true)
  expect(changed).toHaveBeenCalledOnce()
  expect(changed.mock.calls[0]![0]).toBe(false)
})
