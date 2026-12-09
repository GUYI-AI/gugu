import { afterEach, describe, expect, it, vi } from 'vitest'

// session_list_models output_modalities (gugu-dev#2548): OpenRouter's words. Kinds other than text are the account's
// Gugu models, answered the same for any harness, shape or machine; a kind with no models lists none.
const { runRemoteSessionAction } = await import('../../../../apps/desktop/electron/session/main/core/sessions/session-orchestration')
const { setAccountToolModelsResolver } = await import('../../../../apps/desktop/electron/session/main/core/agents/platform-model-catalog-hook')
const { SESSION_TOOL_DEFS } = await import('../../../../apps/desktop/shared/mcp/gugu-session-tool')
const listModels = SESSION_TOOL_DEFS.find((def) => def.name === 'session_list_models')!

const caller = { sessionId: 'caller', harness: 'claude', transport: 'acp' } as never
const VIDEO = { id: 'video-a', name: 'A', output_modalities: ['video'], price_cny: 0.58, default: true }

afterEach(() => { setAccountToolModelsResolver(null) })

describe('session_list_models output_modalities', () => {
  it('kinds other than text are answered by the account resolver, every row saying what it makes', async () => {
    const resolver = vi.fn(async () => ({ models: [VIDEO], max_price_cny: 1 }))
    setAccountToolModelsResolver(resolver)
    await expect(runRemoteSessionAction(caller, { action: 'list_models', output_modalities: 'video, audio' }))
      .resolves.toEqual({ output_modalities: ['video', 'audio'], models: [VIDEO], max_price_cny: 1 })
    expect(resolver).toHaveBeenCalledExactlyOnceWith(['video', 'audio'])
  })

  it('a kind no model makes lists none', async () => {
    setAccountToolModelsResolver(async () => ({ models: [], max_price_cny: null }))
    await expect(runRemoteSessionAction(caller, { action: 'list_models', output_modalities: 'embeddings' }))
      .resolves.toEqual({ output_modalities: ['embeddings'], models: [], max_price_cny: null })
  })

  it('says so when this host has no account models', async () => {
    await expect(runRemoteSessionAction(caller, { action: 'list_models', output_modalities: 'video' })).rejects.toThrow('video models are not available on this host')
  })

  it('the tool takes OpenRouter\'s words, a comma list or all, and refuses any other', () => {
    for (const value of ['text', 'image,video', 'all', 'speech, transcription', 'rerank', 'decisions']) {
      expect(listModels.schema.safeParse({ output_modalities: value }).success).toBe(true)
    }
    const parsed = listModels.schema.safeParse({ output_modalities: 'chat' })
    expect(parsed.error?.issues[0]?.message).toMatch(/^output_modalities must be all, or a comma list of: text, image, video, audio/)
  })

  it.each([{ harness: 'codex' }, { transport: 'pty' }, { force: true }, { device: 'device:other' }])('the tool refuses the text-only argument %j with another kind', (extra) => {
    for (const value of ['image', 'text,video', 'all']) {
      const parsed = listModels.schema.safeParse({ output_modalities: value, ...extra })
      expect(parsed.error?.issues[0]?.message).toBe(`${Object.keys(extra)[0]} apply to text models only; leave them out with output_modalities ${value}`)
    }
    expect(listModels.schema.safeParse({ output_modalities: 'text', ...extra }).success).toBe(true)
    expect(listModels.schema.safeParse(extra).success).toBe(true)
  })
})
