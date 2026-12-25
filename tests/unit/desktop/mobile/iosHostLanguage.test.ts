import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import { applyLocalePreference } from '../../../../apps/desktop/src/i18n/runtime'
import type { IOSAgentClient, IOSHostState } from '../../../../apps/desktop/src/mobile/ios-host/iosAgentClient'
import { IOSHostRuntimeStore } from '../../../../apps/desktop/src/mobile/ios-host/iosHostRuntimeStore'

const HOST = path.resolve(__dirname, '../../../../apps/mobile/ios/Host')
const sources = readdirSync(HOST).filter(name => name.endsWith('.swift')).map(name => [name, readFileSync(path.join(HOST, name), 'utf8')] as const)

afterEach(() => applyLocalePreference('zh-CN', false))

describe('what the iPhone host says', () => {
  it('asks only for sentences the build writes for it', () => {
    const asked = sources.flatMap(([, source]) => [...source.matchAll(/GuguPhoneText\.say\("(\w+)"\)/g)].map(([, key]) => key!))
    expect(asked.length).toBeGreaterThan(15)
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const { questions, ...texts } = hostCatalog(locale).phoneHost
      expect(Object.keys({ ...texts, approveOnce: questions.approve, cancel: questions.cancel })).toEqual(expect.arrayContaining(asked))
    }
  })

  it('writes no Chinese name, question or refusal of its own', () => {
    // The agent's instructions, and refusals only a program can cause.
    const kept = /let (?:recovery|system) = |是必填的"|GuguHostFailure\(code: "(?:runtime_asset_missing|invalid_runtime_\w+)"/
    expect(sources.flatMap(([name, source]) => source.split('\n')
      .filter(line => !/^\s*\/\//.test(line) && /"[^"]*\p{Script=Han}/u.test(line) && !kept.test(line)).map(line => `${name}: ${line.trim()}`))).toEqual([])
  })

  it('is told again when the App language changes', async () => {
    const binding = { ownerId: '11111111-1111-4111-8111-111111111111', deviceId: 'phone-x', installationId: '22222222-2222-4222-8222-222222222222' }
    const state = { ready: true, status: 'ready' } as IOSHostState
    const client = { available: () => true, configure: vi.fn(async () => state), state: vi.fn(async () => state), listen: vi.fn(async () => async () => {}),
      call: vi.fn(async () => { throw new Error('no settings here') }) } as unknown as IOSAgentClient
    const store = new IOSHostRuntimeStore({ getSnapshot: () => ({ status: 'ready', binding }), subscribe: () => () => {} }, client)
    const stop = store.start()
    await store.whenIdle()
    expect(client.configure).toHaveBeenCalledTimes(1)
    applyLocalePreference('en-US', false)
    await store.whenIdle()
    expect(client.configure).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot().phase).toBe('configured')
    stop()
    applyLocalePreference('zh-CN', false)
    expect(client.configure).toHaveBeenCalledTimes(2)
  })
})
