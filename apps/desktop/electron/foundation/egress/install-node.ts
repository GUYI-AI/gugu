import { createEgress, installEgress, installEnvironmentFetch, type EgressBackend } from '@gugu/core/shared/egress'
import { installSystemCertificates, nodeEgressBackend } from './node'
import { createEnvironmentFetch } from './environment'
import { envRoutes, installProxyRoutes, type RoutesFor } from './proxy-route'

let transport: ReturnType<typeof nodeEgressBackend> | null = null

/** Connections pooled before the host slept are dead. Later requests open new ones as soon as this is called. */
export function dropPooledConnections(): Promise<void> {
  return transport?.closeConnections() ?? Promise.resolve()
}

const stderrLog: EgressBackend['log'] = ({ kind, host, backend }) => {
  process.stderr.write(`${JSON.stringify({ event: 'egress: no answer', kind, host, backend })}\n`)
}

/**
 * The one transport of every host process: undici and ws, with the system roots added to Node's trust store. Routes
 * come from the environment (headless session host, server, CLI) or, on desktop, from Chromium (install.ts). The entry
 * passes `explain` (error-text.ts): this module stays free of the interface texts, which workers do not load.
 */
export function installNodeEgress({ routes = envRoutes(), name = 'node-env', log = stderrLog, explain }: { routes?: RoutesFor; name?: string; log?: EgressBackend['log']; explain?: EgressBackend['explain'] } = {}): void {
  installSystemCertificates()
  installProxyRoutes(routes)
  transport = nodeEgressBackend({ name, routes, log, explain })
  installEgress(createEgress(transport))
  installEnvironmentFetch(createEnvironmentFetch(log, explain))
}

/**
 * Worker processes make requests only on behalf of a harness, in its environment. They install nothing else, so a host
 * request added to a worker later fails loudly ("no backend installed") instead of leaving without the system proxy.
 * No language either: their proxy failures stay `egress <kind>`, which the renderer puts into the person's own.
 */
export function installWorkerEgress(): void {
  installSystemCertificates()
  installEnvironmentFetch(createEnvironmentFetch(stderrLog))
}
