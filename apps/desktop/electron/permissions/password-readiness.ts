export type PasswordAvailability =
  | Readonly<{ status: 'ready'; signal: AbortSignal; assertCurrent(): void }>
  | Readonly<{ status: 'unavailable'; reason: 'password_permission_unavailable' }>
