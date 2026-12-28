/** An account left either way waits this long for its terminals to stop. */
export const TERMINALS_LEFT_MS = 5_000
/** 重启时等进程退出的上限。 */
export const RELAUNCH_EXIT_WATCHDOG_MS = 12_000
/** Changing accounts starts the app again within this: one still running after it did not change. */
export const ACCOUNT_SWITCH_LIMIT_MS = TERMINALS_LEFT_MS + RELAUNCH_EXIT_WATCHDOG_MS
