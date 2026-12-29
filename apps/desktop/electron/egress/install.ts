import { powerMonitor, session } from 'electron'
import { causeCode, type EgressBackend } from '@gugu/core/shared/egress'
import { createLogger } from '../lib/logger'
import { installNodeEgress } from './install-node'
import { egressErrorText } from '../foundation/egress/error-text'
import { cachedProxyAnswers, chromiumRoutes } from '../foundation/egress/proxy-route'

// Errors can include full request/proxy URLs: record the kind and code only, never credentials or query strings.
const log: EgressBackend['log'] = ({ kind, host, backend, cause }) => {
  createLogger('egress').warn({ kind, host, backend, cause: cause instanceof Error ? cause.name : undefined, code: causeCode(cause) }, 'egress: no answer')
}

/** Bounds how long a proxy switched on or off keeps the old route for an origin; see cachedProxyAnswers. */
const PROXY_ANSWER_TTL_MS = 5_000

let chromiumAnswers: ReturnType<typeof cachedProxyAnswers> | null = null

/** The app is quitting: each origin keeps the route it last had, without asking Chromium again (`holdLast`). */
export function holdProxyAnswersForQuit(): void {
  chromiumAnswers?.holdLast()
}

/** Install before the first network operation in each host entrypoint. Desktop routes come from Chromium. */
export function installHostEgress(): void {
  if (process.type !== 'browser') return installNodeEgress({ log, explain: egressErrorText })
  // @@@proxy-config-ready - right after ready Chromium answers DIRECT before reading the proxy config; one reload first.
  const configured = session.defaultSession.forceReloadProxyConfig()
  const answers = cachedProxyAnswers(url => configured.then(() => session.defaultSession.resolveProxy(url)), PROXY_ANSWER_TTL_MS)
  chromiumAnswers = answers
  powerMonitor.on('resume', answers.clear)
  installNodeEgress({ routes: chromiumRoutes(answers.resolve), name: 'node-system', log, explain: egressErrorText })
}
