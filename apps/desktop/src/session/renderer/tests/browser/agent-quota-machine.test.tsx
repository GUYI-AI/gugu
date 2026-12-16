import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocalizationProvider, getLocaleSnapshot, i18n, setLocalePreference } from '@/i18n'
import type { Device } from '@gugu/core/shared/types/chat'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const { AgentQuotaStatus } = await import('@/components/agentStatus/AgentTurnFailureBar')
const { agentMachine } = await import('@/components/agentStatus/agentMachine')
await import('@renderer/lib/stores/app-state')

let root: Root | null = null
let host: HTMLDivElement | null = null
const previousLocale = getLocaleSnapshot().preference

afterEach(() => {
  setLocalePreference(previousLocale)
  root?.unmount()
  host?.remove()
  root = null
  host = null
})

const device = (id: string, label: string, current = false) => ({ device_id: id, label, hostname: `${label}-host`, is_current_device: current } as Device)

// anqihao52 12-16: the agent ran on a remote machine and the account was switched on this computer, which changed nothing for it.
it('addresses the machine the agent runs on, never this computer', () => {
  const devices = [device('pc8', 'PC8', true), device('910b4', '910B4'), { ...device('nameless', ''), hostname: 'nameless-host' }]
  expect(agentMachine('910b4', devices)).toEqual({ machine: '910b4', name: '910B4' })
  expect(agentMachine('pc8', devices)).toEqual({ machine: null, name: null })
  expect(agentMachine('nameless', devices)).toEqual({ machine: 'nameless', name: 'nameless-host' })
  // Still that machine while the device list has not arrived; only its name is not known yet.
  expect(agentMachine('910b4', [])).toEqual({ machine: '910b4', name: null })
})

it.each([
  ['zh-CN', 'remote', '在 910B4 上切换账号'],
  ['zh-CN', 'local', '点击切换账号'],
  ['en-US', 'remote', 'Switch account on 910B4'],
  ['en-US', 'local', 'Switch account'],
] as const)('%s %s: the quota status says where to switch accounts and opens it', async (locale, where, text) => {
  setLocalePreference(locale)
  await page.viewport(720, 200)
  const open = vi.fn()
  const t = i18n.getFixedT(locale, 'messaging')
  const action = where === 'remote' ? t('agent.turnFailure.switchAccountOn', { machine: '910B4' }) : t('agent.turnFailure.switchAccount')
  host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'width:720px'
  root = createRoot(host)
  root.render(
    <LocalizationProvider>
      <AgentQuotaStatus agentId="agent-1" displayName="codex1" avatar={null} state={t('agent.turnFailure.state.fiveHourQuota')}
        action={action} onOpenModel={open} onDismiss={() => {}} />
    </LocalizationProvider>,
  )
  await until('the quota status has rendered', () => !!host?.querySelector('[data-testid="agent-quota-action"]'))
  expect(host.querySelector('[data-testid="agent-quota-action"]')!.textContent).toBe(text)
  const button = host.querySelector<HTMLButtonElement>('[data-testid="agent-quota-status"] button')!
  expect(button.getAttribute('aria-label')).toContain(text)
  button.click()
  expect(open).toHaveBeenCalledTimes(1)
  await page.getByTestId('agent-quota-status').screenshot({ path: `agent-quota-machine-${locale}-${where}.png` })
})
