import type { WebContents } from 'electron'
import { createLogger } from './lib/logger'

/** Grep the main log for this to read what the shell policy (report-only) would have refused. */
export const SHELL_CSP_LOG_PREFIX = '[shell-csp-report-only]'

const logger = createLogger('shell-csp')
const seen = new Set<string>()
const SEEN_MAX = 500
let capped = false

/**
 * Chromium logs each report-only refusal to the console of the frame that broke the policy (`[Report Only] Refused …`).
 * Read off the window's console, so violations from inline scripts that run before any app code, and from frames that
 * inherit the policy (srcdoc), are counted too. Each distinct message is logged once per process.
 */
export function reportShellCspViolations(contents: WebContents): void {
  contents.on('console-message', (details) => {
    if (!details.message.startsWith('[Report Only]')) return
    let frame = ''
    try { frame = details.frame?.url ?? '' } catch { /* the frame was disposed before its message arrived */ }
    const key = `${frame}\n${details.message}`
    if (seen.has(key)) return
    if (seen.size >= SEEN_MAX) {
      if (!capped) logger.warn(`${SHELL_CSP_LOG_PREFIX} ${SEEN_MAX} distinct violations logged; further ones are not`)
      capped = true
      return
    }
    seen.add(key)
    logger.warn({ frame, source: details.sourceId, line: details.lineNumber }, `${SHELL_CSP_LOG_PREFIX} ${details.message}`)
  })
}
