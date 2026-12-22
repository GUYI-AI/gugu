// The desktop window's entry. The main process is shared with the server entry, which declares its process's device kind
// before any command runs (server-entry.ts `runCommand`); the window declares its own here the same way.
// @@@device-kind (shared/device-kind.ts) - The declaration runs before ./main is loaded, so the import is dynamic: a static one is
// bundled into a shared chunk that runs first, and main reads the kind while it loads (createDeviceHeartbeatHost).
// build-electron-app.mts checks the built main.js for this order.
process.env.GUGU_DEVICE_KIND = 'desktop'
// Only the window gives an account's process the machine's home (account-processes.ts): one inherited from whatever
// started this app (an agent's terminal) is another installation's.
delete process.env.GUGU_MACHINE_HOME
// @@@desktop-browser-host - Only this entry provides the desktop's browser procedures (Chrome install, login import, data
// clearing); the server's entry loads the same main without them, so its package never carries that code.
void import('./sessionpage/host-api/desktop-browser').then(({ provideDesktopBrowser }) => {
  provideDesktopBrowser()
  return import('./main')
})
