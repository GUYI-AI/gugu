// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PhoneMarketInstallSheet } from '../../../apps/desktop/src/mobile/market/PhoneMarketInstallSheet'
import { SessionHostReplyLost } from '../../../apps/desktop/src/session/shared/lib/ipc/session-host-client'
import { runPhoneAgentInstall } from '../../../apps/desktop/src/mobile/market/phoneAgentInstall'
import { i18n } from '../../../apps/desktop/src/i18n/runtime'
import { clickElement, createReactHarness, deferred, waitForCondition } from '../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

const button = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!

it('installs on only the computers selected in the sheet and retries only failed targets', async () => {
  const pending = deferred<boolean>()
  const installA = vi.fn(() => pending.promise)
  const installB = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const untouched = vi.fn(async () => true)
  const close = vi.fn()
  await harness.render(<PhoneMarketInstallSheet onClose={close} rows={[
    { id: 'one', name: 'First', install: installA },
    { id: 'two', name: 'Second', status: 'update', install: installB },
    { id: 'three', name: 'Other', install: untouched },
    { id: 'offline', name: 'Offline', status: 'offline' },
    { id: 'present', name: 'Installed', status: 'installed' },
  ]} />)
  const submit = button('phone-market-install-confirm')
  expect(submit.disabled).toBe(true)
  expect(button('phone-market-install-device-offline').disabled).toBe(true)
  expect(button('phone-market-install-device-present').getAttribute('aria-checked')).toBe('true')
  await clickElement(button('phone-market-install-device-one'))
  await clickElement(button('phone-market-install-device-two'))
  await clickElement(submit)
  expect(installA).toHaveBeenCalledTimes(1)
  expect(installB).toHaveBeenCalledTimes(0)
  expect(submit.disabled).toBe(true)
  await act(async () => { pending.resolve(true) })
  await waitForCondition(() => !submit.disabled, 'Retry enabled once both installation attempts settle')
  expect(installB).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()
  await clickElement(submit)
  expect(installA).toHaveBeenCalledTimes(1)
  expect(installB).toHaveBeenCalledTimes(2)
  expect(untouched).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it('puts a cancelled computer back as it was, without a failure or a retry', async () => {
  const cancelled = vi.fn<() => Promise<boolean | 'cancelled'>>()
    .mockResolvedValueOnce(false).mockResolvedValueOnce('cancelled').mockResolvedValueOnce(true)
  const close = vi.fn()
  await harness.render(<PhoneMarketInstallSheet onClose={close} rows={[
    { id: 'one', name: 'First', install: cancelled },
    { id: 'present', name: 'Installed', status: 'installed' },
  ]} />)
  const submit = button('phone-market-install-confirm')
  const row = button('phone-market-install-device-one')
  const label = (key: string) => i18n.t(`phoneMarket.${key}`, { ns: 'main' })
  await clickElement(row)
  await clickElement(submit)
  expect(row.querySelector('.phone-market-status')?.textContent).toBe(label('deviceState.failed'))
  expect(submit.textContent).toBe(label('retry'))
  await clickElement(submit)
  expect(row.querySelector('.phone-market-status')).toBeNull()
  expect(row.getAttribute('aria-checked')).toBe('true')
  expect(submit.textContent).toBe(label('install'))
  expect(submit.disabled).toBe(false)
  expect(close).not.toHaveBeenCalled()
  expect(button('phone-market-install-device-present').querySelector('.phone-market-status')?.textContent).toBe(label('deviceState.installed'))
  await clickElement(submit)
  expect(cancelled).toHaveBeenCalledTimes(3)
  expect(close).toHaveBeenCalledTimes(1)
})

it('logs the remote update cause and the stage the host reached, and shows a sentence instead of it', async () => {
  const stop = vi.fn()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const update = vi.fn()
      .mockResolvedValueOnce({ success: false, error: {
        type: 'command-failed', message: 'Managed installation failed.', cause: 'EACCES writing the package', output: 'ERROR EACCES writing the package',
        stage: 'download', lastProgress: { phase: 'installing', elapsedMs: 50 },
      } })
      .mockResolvedValueOnce({ success: true })
    const close = vi.fn()
    await harness.render(<PhoneMarketInstallSheet onClose={close} rows={[{
      id: 'test-host', name: 'Test host', status: 'update',
      install: () => runPhoneAgentInstall({ install: vi.fn(), update, onInstallProgress: listener => {
        listener({ providerId: 'dsh', phase: 'installing', elapsedMs: 50 })
        return stop
      } }, 'test-host', 'dsh', { kind: 'update', method: 'mise' }),
    }]} />)
    await clickElement(button('phone-market-install-device-test-host'))
    await clickElement(button('phone-market-install-confirm'))
    await waitForCondition(() => !!document.querySelector('[role="alert"]'), 'Host failure is visible')
    expect(document.querySelector('[role="alert"]')?.textContent).not.toContain('EACCES writing the package')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Host did not complete agent operation'), expect.objectContaining({
      agentId: 'dsh', operation: 'update', stage: 'host', hostStage: 'download', phase: 'installing',
      diagnostic: expect.stringContaining('EACCES writing the package'),
      lastProgress: { phase: 'installing', elapsedMs: 50 },
    }))
    expect(close).not.toHaveBeenCalled()
    expect(button('phone-market-install-confirm').textContent).toBe(i18n.t('phoneMarket.retry', { ns: 'main' }))
    await clickElement(button('phone-market-install-confirm'))
    expect(update).toHaveBeenCalledTimes(2)
    expect(stop).toHaveBeenCalledTimes(2)
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    warn.mockRestore()
  }
})

it('says the result is unconfirmed after losing the computer mid-install', async () => {
  const stop = vi.fn()
  const install = vi.fn().mockRejectedValue(new SessionHostReplyLost('connection closed'))
  const close = vi.fn()
  await harness.render(<PhoneMarketInstallSheet onClose={close} rows={[{
    id: 'test-host', name: 'Test host',
    install: () => runPhoneAgentInstall({ install, update: vi.fn(), onInstallProgress: listener => {
      listener({ providerId: 'fixture-agent', phase: 'installing', elapsedMs: 12 })
      return stop
    } }, 'test-host', 'fixture-agent', { kind: 'install', method: 'mise' }),
  }]} />)
  await clickElement(button('phone-market-install-device-test-host'))
  await clickElement(button('phone-market-install-confirm'))
  const status = button('phone-market-install-device-test-host').querySelector('.phone-market-status')
  expect(status?.textContent).toBe(i18n.t('phoneMarket.deviceState.unconfirmed', { ns: 'main' }))
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(install).toHaveBeenCalledTimes(1)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()
})

it('does not report an unconfirmed installation if subscribing fails before any request', async () => {
  const install = vi.fn()
  const failure = new Error('progress subscription could not start')
  await expect(runPhoneAgentInstall({ install, update: vi.fn(), onInstallProgress: () => { throw failure } },
    'test-host', 'fixture-agent', { kind: 'install', method: 'mise' })).rejects.toBe(failure)
  expect(install).not.toHaveBeenCalled()
})

it('keeps a confirmed result when removing the progress listener fails', async () => {
  const stop = vi.fn(() => { throw new Error('progress cleanup failed') })
  await expect(runPhoneAgentInstall({ install: vi.fn().mockResolvedValue({ success: true }), update: vi.fn(), onInstallProgress: () => stop },
    'test-host', 'fixture-agent', { kind: 'install', method: 'mise' })).resolves.toBe(true)
  expect(stop).toHaveBeenCalledOnce()
})

it('does not mark an RPC refused before dispatch as unconfirmed', async () => {
  const failure = new Error('host refused the connection')
  const install = vi.fn().mockRejectedValue(failure)
  const stop = vi.fn()
  await expect(runPhoneAgentInstall({ install, update: vi.fn(), onInstallProgress: () => stop },
    'test-host', 'fixture-agent', { kind: 'install', method: 'mise' })).rejects.toBe(failure)
  expect(stop).toHaveBeenCalledOnce()
})
