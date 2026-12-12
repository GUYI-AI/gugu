// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en-US/common'
import zh from '@/i18n/locales/zh-CN/common'
import { MachineConnectionNotice, type MachineConnectionIssue } from '@/components/connection/MachineConnectionNotice'
import { notify } from '@/lib/notices'

vi.mock('@/lib/notices', () => ({ notify: vi.fn() }))

const d22 = { id: 'd22', name: 'd22', offline: true, cached: false }
const mac = { id: 'mac', name: 'mac1', offline: true, cached: false }

describe('machine connection notice', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.clearAllMocks(); vi.unstubAllGlobals() })

  function mount(language = 'en-US', onRetry?: () => Promise<boolean>) {
    const i18n = createInstance()
    void i18n.init({ lng: language, initAsync: false, resources: { 'en-US': { common: en }, 'zh-CN': { common: zh } } })
    return async (issues: readonly MachineConnectionIssue[]) => {
      await act(() => root.render(<I18nextProvider i18n={i18n}>
        <MachineConnectionNotice content="sessions" issues={issues} onRetry={onRetry} />
      </I18nextProvider>))
    }
  }

  it('only describes a repeated machine once and aggregates other machines', async () => {
    const render = mount('zh-CN')
    await render([d22, d22, mac])
    expect(container.querySelectorAll('[data-testid="machine-connection-notice"]')).toHaveLength(1)
    expect(container.textContent).toContain('2 台机器离线')
    expect(container.querySelectorAll('li')).toHaveLength(0)
    await act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    expect([...container.querySelectorAll('li')].map(node => node.textContent)).toEqual(['d22 离线。', 'mac1 离线。'])
  })

  it('expires a dismissal on recovery even when a different machine is still offline', async () => {
    const render = mount()
    await render([d22, mac])
    await act(() => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss machine notice"]')!.click())
    expect(container.querySelector('[data-testid="machine-connection-notice"]')).toBeNull()
    await render([mac])
    expect(container.querySelector('[data-testid="machine-connection-notice"]')).toBeNull()
    await render([d22, mac])
    expect(container.textContent).toContain('d22 is offline.')
    expect(container.textContent).not.toContain('mac1')
  })

  it.each([
    ['en-US', 'Cannot reach d22 right now.', 'Showing the last available content.', 'temporarily unavailable.'],
    ['zh-CN', '暂时连不上 d22。', '显示的是上次的内容。', '暂时看不到。'],
  ])('distinguishes unreachable, cached and unavailable (%s)', async (lang, unreachable, cached, unavailable) => {
    const render = mount(lang)
    await render([{ ...d22, offline: false, cached: true }])
    expect(container.textContent).toContain(unreachable)
    expect(container.textContent).toContain(cached)
    expect(container.textContent).not.toContain(unavailable)
    await render([{ ...d22, offline: false }])
    expect(container.textContent).toContain(unavailable)
    expect(container.textContent).not.toContain(cached)
  })

  it('summarizes a large outage with only the first two names', async () => {
    await mount('zh-CN')(Array.from({ length: 30 }, (_, id) => ({ ...d22, id: String(id), name: `node${id}` })))
    expect(container.textContent).toContain('30 台机器离线：node0、node1 等。')
    expect(container.textContent).not.toContain('node2')
  })

  it('uses the global notice for a failed explicit retry', async () => {
    const onRetry = vi.fn(async () => false)
    await mount('en-US', onRetry)([d22])
    const retry = [...container.querySelectorAll('button')].find(node => node.textContent === 'Retry')!
    await act(async () => retry.click())
    expect(onRetry).toHaveBeenCalledExactlyOnceWith(['d22'])
    expect(notify).toHaveBeenCalledExactlyOnceWith({ title: 'Still unable to connect. Try again later.', tier: 'error' })
    expect(container.textContent).not.toContain('Still unable to connect.')
  })
})
