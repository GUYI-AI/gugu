// The front door through which the desktop main process (main.ts) reaches the session backend for session state services (settings, MCP, provider accounts, integrations, session events, the account token and file resolver hooks).
// Re-exports only: root code imports these names from here, never from ../session directly.
export { sessionEvents } from '../../session/main/core/sessions/session-events'
export { applyGeneratedTitle, sessionTitleIsFallback } from '../../session/main/core/sessions/renameSession'
export { appSettingsService } from '../../session/main/core/settings/settings-service'
export { mcpService } from '../../session/main/core/mcp/services/McpService'
export { connectedSessionIntegrations } from '../../session/main/core/integrations/session-integrations'
export { providerAccountRegistry } from '../../session/main/core/provider-accounts/provider-account-registry-instance'
export { mcpLibraryService } from '../../session/main/core/mcp-library/service'
export { platformCredentials } from '../../session/main/core/integrations/platform-credentials-instance'
export { storedCliSkills } from '../../session/main/core/integrations/cli/stored-cli-skills'
export { listAgentCreationTools } from '../../session/main/core/agents/plugin-registry'
export type { EmdashSessionStartInfo } from '../../session/main/core/acp/emdash-mcp-injector'
export { setAccountAccessTokenReader, setAccountFileResolver } from '../../session/main/core/apps/account-token'
