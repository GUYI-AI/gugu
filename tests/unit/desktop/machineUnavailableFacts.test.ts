import { describe, expect, it } from 'vitest'
import { connectionStateOf } from '@/components/connection/connectionState'
import { cloudWakeFailureText, machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status'
import { machineNotice } from '@renderer/features/remote-hosts/machine-notice'
import { i18n } from '@/i18n/runtime'
import { registerSessionLocaleResources, type SessionMessageValues } from '@renderer/localization/locale-store'

describe('machine availability facts', () => {
  const translate = (key: string) => key

  it('does not call an online device offline after a failed wake', () => {
    expect(connectionStateOf({ deviceOnline: true, cloudWakeFailed: true })).not.toBe('device_offline')
  })

  it('does not call a device offline without a directory reading', () => {
    expect(connectionStateOf({})).not.toBe('device_offline')
    expect(machineUnavailableReason(null, 'd22', translate)).toBe('remoteHost.status.unreachable')
  })

  it('keeps an online host with a failed request distinct from an offline host', () => {
    expect(machineUnavailableReason('reconnecting', 'd22', translate)).toBe('remoteHost.status.unreachable')
  })

  it('keeps verified offline and specific cloud failure distinct', () => {
    expect(connectionStateOf({ deviceOnline: false })).toBe('device_offline')
    expect(machineUnavailableReason('offline', 'd22', translate)).toBe('session.remoteDeviceOffline')
    expect(machineUnavailableReason('wake-failed', 'd22', translate, 'Could not wake the cloud computer')).toBe('Could not wake the cloud computer')
  })
})

describe('live machine notice', () => {
  it.each([
    {
      locale: 'en-US',
      retry: 'Reconnecting to Test machine…',
      firstAttempt: 'Attempt 1',
      failed: 'Could not reach Test machine right now.',
    },
    {
      locale: 'zh-CN',
      retry: '正在重连 Test machine…',
      firstAttempt: '第 1 次尝试',
      failed: '暂时连不上 Test machine。',
    },
  ])('distinguishes an active first retry from a failed connection in $locale', ({ locale, retry, firstAttempt, failed }) => {
    registerSessionLocaleResources()
    const translate = (key: string, values?: SessionMessageValues) => i18n.t(key, {
      ...values, lng: locale, ns: 'session', interpolation: { prefix: '{', suffix: '}' },
    })
    const input = { label: 'Test machine', dials: 1, translate }
    expect(machineNotice({ ...input, connection: 'reconnecting' })).toMatchObject({
      title: retry, description: firstAttempt, waiting: true, delayed: true,
    })
    expect(machineNotice({ ...input, connection: null })).toMatchObject({
      title: failed, description: undefined, waiting: false, delayed: false,
    })
    expect(machineUnavailableReason('reconnecting', input.label, translate)).toBe(failed)
  })
})

describe('reclaimed cloud computer', () => {
  it.each([
    { locale: 'en-US', text: 'Cloud PC was reclaimed by the cloud provider, and its data cannot be recovered.' },
    { locale: 'zh-CN', text: 'Cloud PC 已被云服务商回收，原有数据无法恢复。' },
  ])('says the provider reclaimed it, not a retryable error, in $locale', ({ locale, text }) => {
    registerSessionLocaleResources()
    const translate = (key: string, values?: SessionMessageValues) => i18n.t(key, {
      ...values, lng: locale, ns: 'session', interpolation: { prefix: '{', suffix: '}' },
    })
    expect(cloudWakeFailureText({ reason: 'failed', code: 'computer_lost' }, 'Cloud PC', translate)).toBe(text)
  })
})
