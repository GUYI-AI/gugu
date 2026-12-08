import { afterEach, describe, expect, it, vi } from 'vitest'

// session_list_models model_type image or video (gugu-dev#2548): the account's generation models, answered the same
// for any harness, transport or machine.
const { runRemoteSessionAction } = await import('../../../../apps/desktop/electron/session/main/core/sessions/session-orchestration')
const { setAccountToolModelsResolver } = await import('../../../../apps/desktop/electron/session/main/core/agents/platform-model-catalog-hook')
const { SESSION_TOOL_DEFS } = await import('../../../../apps/desktop/shared/mcp/gugu-session-tool')
const listModels = SESSION_TOOL_DEFS.find((def) => def.name === 'session_list_models')!

const caller = { sessionId: 'caller', harness: 'claude', transport: 'acp' } as never

afterEach(() => { setAccountToolModelsResolver(null) })

describe('session_list_models model_type', () => {
  it('image and video are answered by the account resolver', async () => {
    const resolver = vi.fn(async (modelType: 'image' | 'video') => ({ model_type: modelType, models: [], max_price_cny: 1 }))
    setAccountToolModelsResolver(resolver)
    await expect(runRemoteSessionAction(caller, { action: 'list_models', model_type: 'video' })).resolves.toEqual({ model_type: 'video', models: [], max_price_cny: 1 })
    await expect(runRemoteSessionAction(caller, { action: 'list_models', model_type: 'image' })).resolves.toMatchObject({ model_type: 'image' })
    expect(resolver.mock.calls).toEqual([['video'], ['image']])
  })

  it('says so when this host has no account models', async () => {
    await expect(runRemoteSessionAction(caller, { action: 'list_models', model_type: 'video' })).rejects.toThrow('video models are not available on this host')
  })

  it.each([{ harness: 'codex' }, { transport: 'pty' }, { force: true }, { device: 'device:other' }])('the tool refuses the chat-only argument %j with a generation model type', (extra) => {
    const parsed = listModels.schema.safeParse({ model_type: 'image', ...extra })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues[0]?.message).toBe(`${Object.keys(extra)[0]} apply to chat models only; leave them out with model_type image`)
    expect(listModels.schema.safeParse({ model_type: 'chat', ...extra }).success).toBe(true)
  })
})
