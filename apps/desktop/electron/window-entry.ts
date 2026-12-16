// The desktop window's entry. The main process is shared with the server entry, which loads ./main after it declares
// each account process's device kind (server-entry.ts `runAccount`); the window declares its own here the same way.
// @@@device-kind (shared/device-kind.ts) - The declaration runs before ./main is loaded, so the import is dynamic: a static one is
// bundled into a shared chunk that runs first, and main reads the kind while it loads (createDeviceHeartbeatHost).
// build-electron-app.mts checks the built main.js for this order.
process.env.GUGU_DEVICE_KIND = 'desktop'
void import('./main')
