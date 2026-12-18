import { afterEach } from 'vitest'
import { viewStateCache } from '@renderer/lib/stores/view-state-cache'

// The workspace remembers layout across mounts and restarts (a chat's details page, a reading position, a fold), and in
// the browser it lives in the page's localStorage, which stays between files. Each test starts from the default layout.
function resetWorkspace(): void {
  viewStateCache.forget('workspace:')
  viewStateCache.forgetMemory('workspace:')
}
resetWorkspace()
afterEach(resetWorkspace)
