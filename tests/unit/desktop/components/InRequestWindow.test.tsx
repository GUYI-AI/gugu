// @vitest-environment jsdom
import { expect, it, onTestFinished } from 'vitest'
import { InRequestWindow } from '@/components/InRequestWindow'
import { Sheet } from '@/components/ui/Sheet'
import { createReactHarness } from '../../../support/testHarness'

it('opens what an app-wide host shows above the page modal it was asked from', async () => {
  const harness = createReactHarness()
  onTestFinished(() => harness.cleanup())
  await harness.render(<InRequestWindow><Sheet onClose={() => {}} ariaLabel="forward" testId="forward">forward</Sheet></InRequestWindow>)
  const layer = document.querySelector('[data-testid=forward]')!.closest<HTMLElement>('.gg-dialog-viewport')!
  expect(layer.style.zIndex).toContain('calc(var(--z-settings) + 1)')
})
