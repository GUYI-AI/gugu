import { afterEach } from 'vitest'

// The workspace remembers layout across mounts and restarts (a chat's details page, a reading position, a fold), and in
// the browser it lives in the page's localStorage, which stays between files. Each file and each test starts from the
// default layout. The store is not imported here: a setup file loads before the test file's mocks, and loading app
// modules this early would load them unmocked. At the file's start only its stored rows go; after each test the
// test file has loaded the store (with its mocks), and its memory goes too.
const STORED = 'gugu.view-state:workspace:'
for (const key of Object.keys(localStorage)) if (key.startsWith(STORED)) localStorage.removeItem(key)
afterEach(async () => {
  const { viewStateCache } = await import('@renderer/lib/stores/view-state-cache')
  viewStateCache.forget('workspace:')
  viewStateCache.forgetMemory('workspace:')
})
