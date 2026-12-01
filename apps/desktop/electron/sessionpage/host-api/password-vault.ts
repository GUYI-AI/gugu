// Root password-vault/** (beta host and login, plus every type) reaches the session backend only through this file; browser-use.ts and beta-messages.ts take values from password-vault-log.ts and password-vault-asks.ts.
export { browserWebContentsRegistry } from '../../session/main/core/browser/browser-webcontents-registry'
export { credentialBindingMatches } from '../../session/main/core/browser/credential-binding'
export { createCredentialExecution } from '../../session/main/core/browser/credential-execution'
export type {
  FixedOutcomeAuditPort,
  FixedVaultUseSettlementSink,
  PostUseAuditProof,
  PostUseAuditResult,
  RecordedPostUseAudit,
  UseOutcomeContext,
} from '../../session/main/core/browser/credential-settlement-contract'
export type {
  AuditedCredentialUseLease,
  CredentialLoginOutcome,
  CredentialUseBinding,
  CredentialUseCleanup,
  CredentialUseLease,
  VaultUseCapability,
} from '../../session/main/core/browser/credential-use-contract'
export { credentialWebsiteOrigin } from '../../session/main/core/browser/credential-website'
export { AgentPageFill } from '../../session/main/core/browser/vault-agent-page-fill'
export type { AgentPageReview } from '../../session/main/core/browser/vault-agent-page-fill'
export { passwordGrantCandidates, passwordGrantSubjects, passwordRequestPresentation } from '../../session/main/core/sessions/password-beta-presentation'
export { log } from '../../session/main/lib/logger'
