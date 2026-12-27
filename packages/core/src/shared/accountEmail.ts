/**
 * @@@account-email - the sign-in email as a person may see it, or ''. Some accounts hold one under the reserved
 * `.invalid` domain (RFC 2606) that reaches nobody and is never shown: a phone account's alias, given so that a headless
 * machine can be authorised for it, and an organization account's own. The latter's address, if it has one, is said by
 * its own page (PageSpace.address).
 */
export function accountEmail(email: string | null | undefined): string {
  return email && !email.toLowerCase().endsWith('.invalid') ? email : ''
}

/** An account made by phone: it has no email, and a text message is how its codes reach it. */
export const isPhoneAccount = (email: string | null | undefined): boolean => !accountEmail(email)
