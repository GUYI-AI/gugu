import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/phoneAuth', () => ({ requestPhoneOtp: vi.fn(), verifyPhoneOtp: vi.fn() }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }))
vi.mock('@/lib/googleLogin', () => ({ googleLogin: { available: true, subscribe: () => () => {}, getSnapshot: () => idle } }))
const idle = { phase: 'idle', busy: false }
// The page was restarted against a self-hosted server.
const host = globalThis as { guguOwnServer?: object; guguOwnServerHost?: object }
host.guguOwnServer = { url: 'https://gugu.example.com', anonKey: 'key' }
host.guguOwnServerHost = { probe: vi.fn(), connect: vi.fn(), leave: vi.fn() }
const { LoginPage } = await import('@/pages/LoginPage')

let box: HTMLDivElement, root: Root
const button = (label: string) => [...box.querySelectorAll('button')].find(node => node.textContent === label)

beforeAll(async () => { await i18n.changeLanguage('zh-CN') })
afterEach(() => { root.unmount(); box.remove(); resetInstallationCapabilitiesForTest() })

it('offers phone sign-in on a self-hosted server that declares it, and not while another address is being typed', async () => {
  await page.viewport(1080, 760)
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['phone_sign_in']) })
  box = document.createElement('div'); document.body.append(box)
  root = createRoot(box)
  flushSync(() => root.render(<LoginPage />))
  expect(button('用手机号登录')).toBeDefined()
  expect(button('用 Google 登录')).toBeUndefined()
  box.querySelector<HTMLElement>('[data-testid=own-server-card]')!.click()
  await until('the box takes an address', () => !box.querySelector<HTMLInputElement>('[data-testid=own-server-url]')!.readOnly)
  await until('the phone way is gone', () => !button('用手机号登录') || !button('用手机号登录')!.checkVisibility({ visibilityProperty: true }))
})
