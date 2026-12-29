import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }))
vi.mock('@gugu/edition/renderer', async original => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>()
  return { edition: { ...edition, login: { useSignIn: () => ({ pane: null, footer: <button data-testid="edition-entry">Team sign-in</button> }) } } }
})
// The page was restarted against a self-hosted server.
const host = globalThis as { guguOwnServer?: object; guguOwnServerHost?: object }
host.guguOwnServer = { url: 'https://gugu.example.com', anonKey: 'key' }
host.guguOwnServerHost = { probe: vi.fn(), connect: vi.fn(), leave: vi.fn() }
const { LoginPage } = await import('@/pages/LoginPage')

let box: HTMLDivElement, root: Root
const entry = () => box.querySelector('[data-testid=edition-entry]')

beforeAll(async () => { await i18n.changeLanguage('zh-CN') })
afterEach(() => { root.unmount(); box.remove() })

it('offers the edition\'s sign-in on a self-hosted server, and not while another address is being typed', async () => {
  await page.viewport(1080, 760)
  box = document.createElement('div'); document.body.append(box)
  root = createRoot(box)
  flushSync(() => root.render(<LoginPage />))
  expect(box.querySelector<HTMLInputElement>('[data-testid=own-server-url]')!.value).toBe('gugu.example.com')
  expect(entry()).not.toBeNull()
  box.querySelector<HTMLElement>('[data-testid=own-server-card]')!.click()
  await until('the box takes an address', () => !box.querySelector<HTMLInputElement>('[data-testid=own-server-url]')!.readOnly)
  expect(entry()).toBeNull()
})
