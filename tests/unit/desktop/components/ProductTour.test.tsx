// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { openTourSidebar } from '../../../../apps/desktop/src/components/productTour/tourTargets'
import { publishPanelToggle } from '../../../../apps/desktop/src/lib/panelToggles'

it('opens the real menu’s collapsed sidebar before the guide starts', () => {
  const toggle = vi.fn()
  const release = publishPanelToggle('list:sessions', { open: false, label: 'Expand sidebar', toggle })
  try {
    openTourSidebar()
    expect(toggle).toHaveBeenCalledOnce()
  } finally { release() }
})
