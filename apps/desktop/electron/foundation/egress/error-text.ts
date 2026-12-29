import type { EgressErrorKind } from '@gugu/core/shared/egress'
import { hostCopy } from '../host-locale-store'

/** The one sentence a person or an agent reads when a request got no answer: what is wrong, in their terms, and what to do. */
export function egressErrorText(kind: EgressErrorKind): string {
  const copy = hostCopy().egress
  switch (kind) {
    case 'proxy-auth': return copy.proxyAuth
    case 'tls': return copy.tls
    case 'proxy': return copy.proxy
    default: return copy.unreachable
  }
}
