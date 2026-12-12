// @vitest-environment jsdom
import { type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CreateTarget } from '@/components/session-watch/CreateTarget'
import { assembleComposerModelOptions } from '@renderer/features/sessions/session-config/use-composer-model-options'
import { clickElement, createReactHarness } from '../../support/testHarness'

vi.mock('react-i18next', async original => ({
  ...await original<object>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/mobile/composer/PhoneComposerControls', () => ({
  PhoneComposerControl: ({ label, testId, onClick }: { label: string; testId: string; onClick: () => void }) =>
    <button data-testid={testId} onClick={onClick}>{label}</button>,
  PhoneComposerControlRow: ({ children }: { children: ReactNode }) => children,
  PhoneComposerSheet: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

it('uses the same platform model name as the desktop list inside Work', async () => {
  const options = assembleComposerModelOptions(null, [
    { id: 'gpt-6.2-sol', displayName: 'gpt-6.2-sol', creditMultiplier: 1, contextWindow: null },
  ], 'Codex')
  const id = 'platform:gpt-6.2-sol'
  expect(options?.[id]?.shortName).not.toBe(options?.[id]?.name)
  await harness.render(<CreateTarget machine={undefined} machineLabel={() => ''} busy={false}
    existingSession={{ agentName: 'Codex', model: { options, selected: id } }} />)
  await clickElement(harness.container.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-model-device"]')!)
  expect(harness.container.querySelector('[data-dimension="model"] .gg-phone-composer-summary-value')?.textContent)
    .toBe(options?.[id]?.name)
})
