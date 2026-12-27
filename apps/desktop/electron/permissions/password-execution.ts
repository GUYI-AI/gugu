import type { CredentialUseBinding } from '../password-vault/credential/credential-use-contract'

export type PasswordPermissionTarget = Omit<CredentialUseBinding, 'requestId' | 'useId'>
export type PasswordPermissionCheck =
  | { stage: 'request'; target: PasswordPermissionTarget }
  | { stage: 'before_fill' | 'before_submit' | 'before_handoff'; target: CredentialUseBinding }
/** Eligibility only. The caller STILL needs the existing person approval and unique submission claim. */
export interface PasswordPermissionGuard {
  readonly signal: AbortSignal
  readonly requiresPersonConfirmation: true
  assertCurrent(): void
}
export interface PasswordPermissionPort {
  revalidate(input: PasswordPermissionCheck, signal: AbortSignal): Promise<PasswordPermissionGuard>
}
