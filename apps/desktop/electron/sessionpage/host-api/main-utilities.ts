// Used by browser-user-agent-bootstrap.ts, page-navigation-bootstrap.ts, extension-session-mcp.ts, gugu-mcp-host.ts and stable-mcp-persistence.ts: the only way root reaches the session backend for these side-effect-free leaf helpers (only such leaves belong here).
export { stripEmbeddedBrowserTokens } from '../../session/main/core/browser/browser-user-agent'
export { trackPageNavigation } from '../../session/main/core/browser/page-navigation-tracker'
export { resolvesInside } from '../../session/main/core/extensions/path-containment'
export { EndpointPorts, PersistedRecords, agentEndpointServer, listenStable } from '../../session/main/lib/stable-endpoint'
export type { EndpointLog } from '../../session/main/lib/stable-endpoint'
