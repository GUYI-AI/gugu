// The server mark is also drawn in the session page, a React root of its own with none of the app's providers.
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { sessionCoordinator } from '@/lib/sessionCoordinator'
import { OwnServerButton, PhoneOwnServerButton } from '@/pages/login/OwnServer'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

const host = globalThis as { guguOwnServer?: unknown; guguOwnServerHost?: unknown }
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  delete host.guguOwnServer
  delete host.guguOwnServerHost
  vi.restoreAllMocks()
})

it.each([['the mark', OwnServerButton], ['the phone’s mark', PhoneOwnServerButton]])('signs out from %s and keeps the server, which only its own button leaves', async (_case, Mark) => {
  const leave = vi.fn(async () => {})
  host.guguOwnServer = { url: 'https://gugu.example.test', anonKey: 'anon' }
  host.guguOwnServerHost = { probe: vi.fn(), connect: vi.fn(), leave }
  const logout = vi.spyOn(sessionCoordinator, 'logout').mockResolvedValue({ success: true })
  harness = createReactHarness()
  await harness.render(<Mark />)
  await userEvent.click(page.getByTestId('own-server-mark'))
  await userEvent.click(page.getByTestId('own-server-signout'))
  await until('signed out', () => logout.mock.calls.length === 1)
  await expect.element(page.getByTestId('own-server-panel')).not.toBeInTheDocument()
  expect(leave).not.toHaveBeenCalled()
  await userEvent.click(page.getByTestId('own-server-mark'))
  await userEvent.click(page.getByTestId('own-server-leave'))
  await until('the server is left', () => leave.mock.calls.length === 1)
  expect(logout).toHaveBeenCalledTimes(2)
})

it('goes back to the official server without signing out where the host keeps every server’s sign-ins', async () => {
  const leave = vi.fn(async () => {})
  host.guguOwnServer = { url: 'https://gugu.example.test', anonKey: 'anon' }
  host.guguOwnServerHost = { probe: vi.fn(), connect: vi.fn(), leave, keepsSignIns: true }
  const logout = vi.spyOn(sessionCoordinator, 'logout').mockResolvedValue({ success: true })
  harness = createReactHarness()
  await harness.render(<OwnServerButton />)
  await userEvent.click(page.getByTestId('own-server-mark'))
  // Its words no longer say it signs out.
  await expect.element(page.getByTestId('own-server-leave')).not.toHaveTextContent(/退出|Sign out/)
  await userEvent.click(page.getByTestId('own-server-leave'))
  await until('the server is left', () => leave.mock.calls.length === 1)
  expect(logout).not.toHaveBeenCalled()
})
