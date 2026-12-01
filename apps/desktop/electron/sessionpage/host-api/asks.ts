// Used by device-actions/capability-ask.ts and (through password-vault-asks.ts) password-vault/beta-messages.ts: the only way root reaches the session backend's asks; it stays lazy, like the dynamic imports it replaces.
export const loadAsks = () => import('../../session/main/core/asks')
