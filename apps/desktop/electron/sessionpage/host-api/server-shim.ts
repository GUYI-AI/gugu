// Only server/server-electron-shim.ts imports this facade so the desktop app never loads the headless stand-in.
export * as headless from '../../session/headless/electron-shim'
