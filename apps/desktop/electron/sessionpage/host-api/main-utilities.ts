// Used by gugu-mcp-host.ts and stable-mcp-persistence.ts: the only way root reaches the session backend for these side-effect-free leaf helpers (only such leaves belong here).
export { EndpointPorts, PersistedRecords, agentEndpointServer, listenStable } from '../../session/main/lib/stable-endpoint'
export type { EndpointLog } from '../../session/main/lib/stable-endpoint'
