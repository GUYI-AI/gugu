// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IntegrationsProvider, useIntegrationsContext } from '@/session/renderer/features/integrations/integrations-provider'
import { LibraryHostProvider, LOCAL_LIBRARY_HOST, type LibraryHost, type LibraryIntegrationsRpc } from '@/session/renderer/features/library/library-host'
import { createReactHarness } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
let context: ReturnType<typeof useIntegrationsContext>

function ReadIntegrations() {
  context = useIntegrationsContext()
  return null
}

function openHost(host: LibraryHost) {
  return harness.render(
    <LibraryHostProvider value={host}>
      <IntegrationsProvider><ReadIntegrations /></IntegrationsProvider>
    </LibraryHostProvider>,
  )
}

beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

function integrationReads() {
  return {
    ...LOCAL_LIBRARY_HOST.integrations,
    list: vi.fn<LibraryIntegrationsRpc['list']>().mockResolvedValue([]),
    checkAllConnections: vi.fn<LibraryIntegrationsRpc['checkAllConnections']>().mockResolvedValue({}),
    checkConfiguredConnections: vi.fn<LibraryIntegrationsRpc['checkConfiguredConnections']>().mockResolvedValue({}),
  }
}

it('stops a cancelled CLI attempt even if its tool preparation later reports ready', async () => {
  const preparation = Promise.withResolvers<Awaited<ReturnType<LibraryIntegrationsRpc['cliToolPrepare']>>>()
  const integrations = {
    ...integrationReads(),
    cliToolPrepare: vi.fn<LibraryIntegrationsRpc['cliToolPrepare']>().mockReturnValue(preparation.promise),
    cliLoginStart: vi.fn<LibraryIntegrationsRpc['cliLoginStart']>(),
    cancelAuthorization: vi.fn<LibraryIntegrationsRpc['cancelAuthorization']>(),
  }
  await openHost({ ...LOCAL_LIBRARY_HOST, key: 'characterization-cli', integrations })
  const id = 'dingtalk'
  let pending: ReturnType<typeof context.startCliLogin> | undefined
  await act(async () => { pending = context.startCliLogin(id) })
  expect(integrations.cliToolPrepare).toHaveBeenCalledWith(id, expect.any(AbortSignal))
  expect(context.isIntegrationMutating(id)).toBe(true)

  await act(async () => {
    context.cancelIntegrationAuthorization(id)
    preparation.resolve({ status: 'ready' })
    await expect(pending).resolves.toMatchObject({ success: false, cancelled: true })
  })
  expect(integrations.cancelAuthorization).toHaveBeenCalledExactlyOnceWith(id)
  expect(integrations.cliLoginStart).not.toHaveBeenCalled()
  expect(context.isIntegrationMutating(id)).toBe(false)
})

it('keeps an offline remote host out of the checking state', async () => {
  const integrations = integrationReads()
  await openHost({
    ...LOCAL_LIBRARY_HOST,
    key: 'remote:characterization-offline',
    integrations,
    remote: { deviceId: 'characterization-offline', deviceLabel: 'Offline host', online: false, lastSeenAt: null },
  })
  expect(context.hasList).toBe(false)
  expect(context.isCheckingConnections).toBe(false)
  expect(context.isCheckingConfiguredConnections).toBe(false)
  expect(integrations.list).not.toHaveBeenCalled()
  expect(integrations.checkAllConnections).not.toHaveBeenCalled()
  expect(integrations.checkConfiguredConnections).not.toHaveBeenCalled()
})
