// @@@launcher-facts — what only whoever starts this process knows: where the app's files are, which version it is,
// whether it is a packaged desktop. Every start path says all three: the server launcher (scripts/gugu-server/launcher.mjs),
// a run of another installed version (electron/server/server-account-versions.ts), the desktop window's account process
// (electron/account-process/account-processes.ts) and the dev task host (vite.config.mts). A process without one was started
// wrong; it says so instead of guessing (no "(开发构建)", no null version).
export type LauncherFact = 'GUGU_TASK_HOST_APP_PATH' | 'GUGU_TASK_HOST_VERSION' | 'GUGU_TASK_HOST_PACKAGED'

export function launcherFact(name: LauncherFact): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: whoever starts this process must say it`)
  return value
}
