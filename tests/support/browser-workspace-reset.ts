// The workspace remembers layout across mounts and restarts (a chat's details page, a reading position, a fold), and in
// the browser it lives in the page's localStorage, which stays between files: each file starts from the default layout.
// Nothing is imported here: a setup file loads before the test file's mocks, and loading app modules from it (even
// later, after a test) loads them under a file's partial mocks that never meant to load them. A file whose tests draw
// the workspace resets it between its own tests with tests/support/forget-workspace.ts.
const STORED = 'gugu.view-state:workspace:'
for (const key of Object.keys(localStorage)) if (key.startsWith(STORED)) localStorage.removeItem(key)
