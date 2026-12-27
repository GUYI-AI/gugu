import tls from 'node:tls'

export function bundledCaPem(): string { return `${tls.rootCertificates.join('\n')}\n` }

/** What Gugu's own requests trust: Node's roots and the ones this computer was told to. */
const trustedRoots = (): string[] => [...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]

export function trustedCaPem(): string { return `${trustedRoots().join('\n')}\n` }

export function installSystemCertificates(): void {
  tls.setDefaultCACertificates(trustedRoots())
}
