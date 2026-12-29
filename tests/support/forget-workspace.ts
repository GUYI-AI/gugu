import { afterEach } from 'vitest'
import { viewStateCache } from '@renderer/lib/stores/view-state-cache'

// Imported by a test file whose tests draw the workspace: each test starts from the default layout, as each file does
// (browser-workspace-reset.ts). Imported from the test file, the store loads with that file's mocks.
afterEach(() => {
  viewStateCache.forget('workspace:')
  viewStateCache.forgetMemory('workspace:')
})
