// Root password-vault/browser-use.ts reaches the session backend only through this file (kept apart from password-vault.ts: LocalPasswordVault loads it without the beta host's database and browser modules).
export { log } from '../../session/main/lib/logger'
