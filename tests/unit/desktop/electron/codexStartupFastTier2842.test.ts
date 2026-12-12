import { expect, it } from 'vitest'
import { codexStartupFastTier } from '../../../../apps/desktop/electron/sessionpage/codex-startup-fast-tier'

const catalog = {
  kind: 'ready' as const, selected: 'native-a', models: [], efforts: [], selectedEffort: null,
  fastMode: { configId: 'fast', selected: 'off', available: [{ id: 'off', name: 'Off' }, { id: 'on', name: 'On' }] },
}
it("pins the native Fast tier only for a verified target, leaving the tier to the person's own config otherwise", () => {
  const input = { enabled: true, model: 'native-a', catalog }
  expect(codexStartupFastTier(input)).toBe('priority')
  expect(codexStartupFastTier({ ...input, enabled: false })).toBeUndefined()
  expect(codexStartupFastTier({ ...input, model: 'unsupported-target' })).toBeUndefined()
  expect(codexStartupFastTier({ ...input, catalog: null })).toBeUndefined()
  expect(codexStartupFastTier({ ...input, catalog: { ...catalog, fastMode: undefined } })).toBeUndefined()
})
