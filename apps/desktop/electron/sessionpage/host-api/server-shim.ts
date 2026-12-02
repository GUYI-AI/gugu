// Root server/server-electron-shim.ts reaches the session backend's headless Electron stand-in only through this file (kept apart from foundation/shell-escape.ts so the desktop app never loads it).
export * as headless from '../../session/headless/electron-shim'
