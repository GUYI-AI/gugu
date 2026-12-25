// The front door through which the desktop main process reaches where an account's Apps, sessions and its connections'
// sign-ins are kept and where its terminals run, to bring what the window kept into the account (account-process/window-data-carry.ts), and with which it goes.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { ANTIGRAVITY_TOKEN, antigravitySignInSaved } from '../../session/main/core/agents/antigravity-auth-slot'
export { claudeIdentityAt, mergeAccount, oauthIsOlder, oauthOf, readAccountAt, vaultAt, withOauth } from '../../session/main/core/agents/claude-auth-slot'
export { createClaudeCredentialStore, type ClaudeCredentialStore } from '../../session/main/core/agents/claude-credential-store'
export { codexAuthIdentity } from '../../session/main/core/agents/codex-auth-slot'
export { CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME } from '../../session/main/db/default-path'
export { APP_INSTALL_DIRECTORIES, APP_INSTALL_DIRECTORY } from '../../session/main/migrations/app-install-directory'
export { BACKEND_SESSION_PREFIX, defaultTmuxBackendDeps } from '../../session/main/core/pty/tmux-backend-deps'
export { decodeTmuxSessionName, TMUX_SESSION_PREFIX } from '../../session/main/core/pty/tmux-session-name'
