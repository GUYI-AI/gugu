// Used by shellPath.ts: the only way root reaches the session backend for login-shell environment helpers (apart from main-utilities.ts: childProcessEnv loads the whole agent registry).
export { SHELL_ENV_CAPTURE_GUARD, buildExternalToolEnv } from '../../session/main/utils/childProcessEnv'
export { getWindowsEnvValue, getWindowsPathEnvKey, mergeWindowsPath, prependWindowsPathEntry } from '../../session/main/utils/windows-env'
