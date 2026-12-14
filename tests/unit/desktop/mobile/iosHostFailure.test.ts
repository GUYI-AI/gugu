import { expect, test, vi } from 'vitest'
import { IOSHostRuntimeStore } from '../../../../apps/desktop/src/mobile/ios-host/iosHostRuntimeStore'
import type { IOSAgentClient, IOSHostState } from '../../../../apps/desktop/src/mobile/ios-host/iosAgentClient'

const binding = { ownerId: 'owner-a', deviceId: 'phone-install-a-owner-a', installationId: 'install-a' }
const owner = { getSnapshot: () => ({ status: 'ready', binding }), subscribe: () => () => {} }

test('records a failed native state once until its error changes or it recovers', async () => {
  let wake = () => {}
  let host: IOSHostState = { ...binding, status: 'failed', ready: false, taskTimeline: false, sessions: [],
    project: null, lastHeartbeatAt: null, error: 'Packaged runtime could not load.', errorCode: 'runtime_load_failed' }
  const client: IOSAgentClient = {
    available: () => true, configure: async () => host, state: async () => host,
    call: async () => ({ error: { code: 'host_not_ready', message: 'Not ready', admission: 'rejected' } }),
    stop: async () => {}, listen: async (_binding, changed) => { wake = changed; return async () => {} },
  }
  const report = vi.fn()
  const store = new IOSHostRuntimeStore(owner, client, undefined, report)
  const stop = store.start()
  await store.whenIdle()
  expect(report).toHaveBeenCalledExactlyOnceWith({ code: 'runtime_load_failed', message: 'Packaged runtime could not load.' })
  wake(); await store.whenIdle()
  expect(report).toHaveBeenCalledTimes(1)
  host = { ...host, status: 'ready', ready: true, taskTimeline: true, error: null, errorCode: null }
  wake(); await store.whenIdle()
  host = { ...host, status: 'failed', ready: false, taskTimeline: false, error: 'Cloud HTTP status 503', errorCode: 'cloud_http_error' }
  wake(); await store.whenIdle()
  expect(report).toHaveBeenCalledTimes(2)
  expect(report).toHaveBeenLastCalledWith({ code: 'cloud_http_error', message: 'Cloud HTTP status 503' })
  stop()
})

test('records a coded configure rejection instead of dropping startup errors', async () => {
  const report = vi.fn()
  const client = { available: () => true, configure: async () => { throw { code: 'runtime_load_failed', message: 'Missing runtime export' } } } as unknown as IOSAgentClient
  const store = new IOSHostRuntimeStore(owner, client, undefined, report)
  const stop = store.start()
  await expect(store.whenIdle()).rejects.toMatchObject({ code: 'runtime_load_failed' })
  expect(store.getSnapshot().error).toMatchObject({ code: 'runtime_load_failed', message: 'Missing runtime export' })
  expect(report).toHaveBeenCalledExactlyOnceWith({ code: 'runtime_load_failed', message: 'Missing runtime export' })
  stop()
})

test('the next successful host event read restores the projection and local settings without a restart', async () => {
  let wake = () => {}
  const ready: IOSHostState = { ...binding, status: 'ready', ready: true, taskTimeline: true, sessions: [],
    project: null, lastHeartbeatAt: null, error: null, errorCode: null }
  const value = { enabled: false, sound: true }
  const meta = { value, defaults: value, overrides: value }
  const state = vi.fn(async () => ready)
  const configure = vi.fn(async () => ready)
  const client: IOSAgentClient = {
    available: () => true, configure, state, call: async <T>() => ({ result: meta as T }),
    stop: async () => {}, listen: async (_binding, changed) => { wake = changed; return async () => {} },
  }
  const settings = vi.spyOn(client, 'call')
  const store = new IOSHostRuntimeStore(owner, client)
  const stop = store.start()
  await store.whenIdle()
  state.mockRejectedValueOnce({ code: 'host_failed', message: 'Temporary read failure' })
  wake()
  await expect(store.whenIdle()).rejects.toMatchObject({ code: 'host_failed' })
  expect(store.getSnapshot()).toMatchObject({ phase: 'failed', host: null, settings: { status: 'unknown' } })
  wake(); await store.whenIdle()
  expect(store.getSnapshot()).toMatchObject({ phase: 'configured', host: ready, error: null, settings: { status: 'ready', meta } })
  wake(); await store.whenIdle()
  expect(configure).toHaveBeenCalledOnce()
  expect(settings).toHaveBeenCalledTimes(2)
  expect(settings).toHaveBeenLastCalledWith(binding, expect.any(String), 'appSettings.getWithMeta', ['notifications'])
  stop()
})
