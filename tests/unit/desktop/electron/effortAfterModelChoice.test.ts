import { describe, expect, it, vi } from 'vitest'

const platformRecord = vi.hoisted(() => ({ value: undefined as { modelId: string } | undefined }))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/platform-model-selection', () => ({
  sessionPlatformModel: async () => platformRecord.value,
}))

const { effortAfterModelChoice, recordedModelOf } = await import('../../../../apps/desktop/electron/session/main/core/sessions/effort-after-model-choice')

const glmFlash = { source: 'platform', modelId: 'glm-5.3-flash' } as const
const customNoLevels = { source: 'own', modelId: 'custom:conn-1/mock-openai' } as const

describe('the level a session record keeps after a model choice', () => {
  it('a switch to another model that names no level drops the old model\'s level', () => {
    expect(effortAfterModelChoice({ current: 'low', effort: undefined, before: glmFlash, after: customNoLevels })).toBeUndefined()
  })

  it('a switch that names a level records it; null drops it', () => {
    expect(effortAfterModelChoice({ current: 'low', effort: 'high', before: glmFlash, after: customNoLevels })).toBe('high')
    expect(effortAfterModelChoice({ current: 'low', effort: null, before: glmFlash, after: glmFlash })).toBeUndefined()
  })

  it('a restart onto the same model (a context choice) keeps the level', () => {
    expect(effortAfterModelChoice({ current: 'low', effort: undefined, before: glmFlash, after: glmFlash })).toBe('low')
    expect(effortAfterModelChoice({ current: 'low', effort: undefined, before: glmFlash, after: null })).toBe('low')
  })

  it('the same id on the other billing path is another model', () => {
    expect(effortAfterModelChoice({ current: 'low', effort: undefined, before: glmFlash, after: { source: 'own', modelId: 'glm-5.3-flash' } })).toBeUndefined()
  })

  it('reads the recorded model from the platform record first, else config.model', async () => {
    platformRecord.value = { modelId: 'glm-5.3-flash' }
    await expect(recordedModelOf('s', { model: 'ignored' })).resolves.toEqual(glmFlash)
    platformRecord.value = undefined
    await expect(recordedModelOf('s', { model: ' custom:conn-1/mock-openai ' })).resolves.toEqual(customNoLevels)
    await expect(recordedModelOf('s', {})).resolves.toEqual({ source: 'own', modelId: null })
  })
})
