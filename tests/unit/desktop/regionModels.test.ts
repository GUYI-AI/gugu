/** The China build swaps the models the client names itself; everywhere else they stay what they were. */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch: vi.fn() } }))
vi.mock('../../../apps/desktop/electron/sessionpage/account-tools-ticket', () => ({
  accountToolsTicket: vi.fn(), accountToolsAvailable: () => true,
}))

async function build(cn: boolean) {
  vi.resetModules()
  vi.doMock('@gugu/core/shared/region', () => ({ CN_BUILD: cn }))
  const { REGION_MODELS } = await import('@gugu/core/shared/regionModels')
  const { pluginRegistry } = await import('@gugu/session-plugins/agents')
  const { resolveClaudeReviewer } = await import('@gugu/session-core/models/auto-review-source')
  const defaults = await import('../../../apps/desktop/src/session/shared/core/sessions/new-session-defaults')
  const { platformAudioTranscription } = await import('../../../apps/desktop/electron/sessionpage/sessionpage-platform-transcription')
  return {
    REGION_MODELS,
    defaults,
    reviewModes: ['claude', 'codex'].filter(id => pluginRegistry.get(id)!.capabilities.autoApprove.modes?.['ai-review']),
    reviewer: resolveClaudeReviewer({
      route: 'platform', mainModel: 'claude-sonnet-5-5', preference: null, connections: [],
      platformModels: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }],
    }),
    transcribes: platformAudioTranscription().available(),
  }
}

afterEach(() => vi.doUnmock('@gugu/core/shared/region'))

describe('region models', () => {
  it('leaves every model where it was outside mainland China', async () => {
    const global = await build(false)
    expect(global.REGION_MODELS).toEqual({
      defaultModel: { claude: 'deepseek-v4.1-flash', codex: 'gpt-6-luna' },
      freeModel: 'gpt-6-luna',
      voiceInput: { model: 'gpt-transcribe', recipient: 'openai', warmUp: true },
      fileTranscribe: { plain: 'gpt-transcribe', speakers: 'gpt-4o-transcribe-diarize' },
      autoReview: true,
    })
    expect(global.reviewModes).toEqual(['claude', 'codex'])
    expect(global.reviewer).toMatchObject({ ok: true, reviewer: { modelId: 'claude-haiku-5-5' } })
    expect(global.transcribes).toBe(true)
  })

  it('names only domestic models in the China build, with no review and no file transcription', async () => {
    const cn = await build(true)
    expect(cn.defaults.DEFAULT_PLATFORM_MODEL_BY_PROVIDER).toEqual({ claude: 'deepseek-v4.1-flash', codex: 'glm-5.3-flash' })
    expect(cn.defaults.DEFAULT_FREE_PLATFORM_MODEL).toBe('deepseek-v4.1-flash')
    expect(cn.REGION_MODELS.voiceInput).toEqual({ model: 'glm-asr-2512', recipient: 'zhipu', warmUp: false })
    expect(cn.reviewModes).toEqual([])
    expect(cn.reviewer).toEqual({ ok: false, reason: 'noReviewer' })
    expect(cn.transcribes).toBe(false)
  })
})
