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
