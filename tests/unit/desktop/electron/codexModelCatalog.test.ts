// @@@vitest-environment node
import { expect, it } from 'vitest'
import { codexModelCatalog } from '../../../../apps/desktop/electron/runtime/codex-model-catalog.mjs'

const levels = (...ids: string[]) => ids.map((effort) => ({ effort, description: effort }))

it('adds the declared levels a codex-known model does not list, and keeps the ones it does', () => {
  const bundled = [{ slug: 'gpt-5.5', supported_reasoning_levels: levels('low', 'high') }]
  const listed = (efforts: string[]) =>
    codexModelCatalog([{ id: 'gpt-5.5-relay', displayName: 'relay', contextWindow: null, efforts }], bundled)
      .models[0]!.supported_reasoning_levels.map((level: { effort: string }) => level.effort)
  expect(listed(['high', 'persistent'])).toEqual(['low', 'high', 'persistent'])
  expect(listed(['high'])).toEqual(['low', 'high'])
  expect(listed([])).toEqual(['low', 'high'])
})
