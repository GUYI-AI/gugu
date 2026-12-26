/** The password vault's error, shared by the host's vault and the session backend's port to it (password-vault/contracts.ts re-exports it). */
export type VaultCode = 'SYSTEM_STORAGE_UNAVAILABLE' | 'LOCKED' | 'UNAVAILABLE' | 'INVALID_INPUT' | 'NOT_INITIALIZED' | 'ALREADY_EXISTS'
  | 'DATA_MISSING' | 'DATA_MISSING_SYNCED' | 'DATA_MISSING_UNOPENED' | 'DATA_DAMAGED' | 'REPLACED' | 'SYNCING' | 'WRONG_ACCOUNT' | 'WRONG_INSTALLATION' | 'CANNOT_UNLOCK'
  | 'LOST' | 'RECOVERY_INVALID' | 'STALE_REFERENCE' | 'STORAGE_FAILED' | 'AUDIT_FAILED' | 'CANCELLED'
export class VaultError extends Error {
  constructor(readonly code: VaultCode) { super(code); this.name = 'VaultError' }
}
