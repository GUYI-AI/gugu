// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IntegrationSetupModal } from '@/session/renderer/features/integrations/integration-setup-modal'
import { Dialog, DialogContent } from '@/session/renderer/lib/ui/dialog'
import { clickElement, createReactHarness } from '../../../support/testHarness'

type Context = ReturnType<typeof import('@/session/renderer/features/integrations/integrations-provider').useIntegrationsContext>

const actions = vi.hoisted(() => ({
  authorizeIntegration: vi.fn<Context['authorizeIntegration']>(),
  cancelIntegrationAuthorization: vi.fn<Context['cancelIntegrationAuthorization']>(),
  startCliLogin: vi.fn<Context['startCliLogin']>(),
  waitCliLogin: vi.fn<Context['waitCliLogin']>(),
}))

vi.mock('@/session/renderer/features/integrations/integrations-provider', () => ({
  useIntegrationsContext: () => ({
    ...actions,
    integrationById: {
      notion: { name: 'Notion', auth: { methods: [{ kind: 'mcp-oauth' }] } },
      dingtalk: { name: 'DingTalk', auth: { methods: [{ kind: 'cli', tool: 'dws', login: 'device-link' }] } },
    },
  }),
}))

vi.mock('@/session/renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }),
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.resetAllMocks()
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

async function open(integration: string) {
  const onSuccess = vi.fn()
  await harness.render(
    <Dialog open><DialogContent>
      <IntegrationSetupModal integration={integration} onSuccess={onSuccess} onClose={() => {}} />
    </DialogContent></Dialog>,
  )
  return onSuccess
}

async function pressAction(label: string) {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button')]
  const button = buttons.find((candidate) => candidate.textContent?.trim().startsWith(label))
  if (!button) throw new Error(`Missing dialog action ${label}. Found: ${buttons.map((candidate) => candidate.textContent).join(', ')}`)
  await clickElement(button)
}

it('cancels browser authorization on unmount and ignores a late approval', async () => {
  const authorization = Promise.withResolvers<Awaited<ReturnType<Context['authorizeIntegration']>>>()
  actions.authorizeIntegration.mockReturnValue(authorization.promise)
  const onSuccess = await open('notion')
  await pressAction('integrations.browserAuthAction')
  expect(actions.authorizeIntegration).toHaveBeenCalledExactlyOnceWith('notion')

  await harness.render(null)
  expect(actions.cancelIntegrationAuthorization).toHaveBeenCalledExactlyOnceWith('notion')
  await act(async () => { authorization.resolve({ success: true }) })
  expect(onSuccess).not.toHaveBeenCalled()
})

it('shows a replacement device code from a pending CLI response before completing', async () => {
  const done = Promise.withResolvers<Awaited<ReturnType<Context['waitCliLogin']>>>()
  const url = 'https://authorization.example/device'
  actions.startCliLogin.mockResolvedValue({ success: true, prompt: { kind: 'device-link', url, code: 'first' } })
  actions.waitCliLogin
    .mockResolvedValueOnce({ status: 'pending', prompt: { kind: 'device-link', url, code: 'replacement' } })
    .mockReturnValueOnce(done.promise)
  const onSuccess = await open('dingtalk')
  await pressAction('integrations.connectAction')
  expect(document.querySelector('[data-testid="cli-device-code"]')?.textContent).toBe('replacement')
  expect(actions.waitCliLogin.mock.calls).toEqual([['dingtalk'], ['dingtalk']])

  await act(async () => { done.resolve({ status: 'connected' }) })
  expect(onSuccess).toHaveBeenCalledOnce()
  expect(actions.cancelIntegrationAuthorization).not.toHaveBeenCalled()
})
