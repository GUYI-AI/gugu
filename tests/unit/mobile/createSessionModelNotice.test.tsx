// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { ModelChoices } from '../../../apps/desktop/src/components/session-watch/CreateOptionsPill'
import { setLocalePreference } from '../../../apps/desktop/src/i18n'
import { createNode, createReactHarness } from '../../support/testHarness'

it.each([
  ['zh-CN', '无法读取模型列表'],
  ['en-US', 'Could not read the model list'],
] as const)('does not promise a default before a failed model read can be retried (%s)', async (locale, message) => {
  const harness = createReactHarness()
  try {
    setLocalePreference(locale)
    await harness.render(createNode(ModelChoices, {
      models: null, harnessName: 'Codex', state: 'failed',
      selection: { harness: 'codex', model: null, permissionMode: null, effort: null },
      onPick: vi.fn(), onLeave: vi.fn(),
    }))
    expect(harness.container.querySelector('[data-testid="agent-watch-create-models-note"]')?.textContent).toBe(message)
  } finally {
    harness.cleanup()
    setLocalePreference('en-US')
  }
})
