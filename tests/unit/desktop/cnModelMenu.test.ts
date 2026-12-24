import { describe, expect, it, vi } from 'vitest'
import { assembleComposerModelOptions } from '@renderer/features/sessions/session-config/use-composer-model-options'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))

describe('China build model menu', () => {
  it('lists Gugu models only, never the harness’s own or a model of the person’s own', () => {
    const options = assembleComposerModelOptions(
      { 'gpt-6-sol': { name: 'GPT-6 Sol' } },
      [{ id: 'glm-5.3-flash', displayName: 'GLM 5.3 Flash', creditMultiplier: 1, contextWindow: null }],
      'Codex',
      undefined,
      null,
      'own',
      { connections: [], providerId: 'codex', agent: undefined },
    )
    expect(Object.keys(options ?? {})).toEqual(['platform:glm-5.3-flash'])
  })
})
