/** A phone account is given this address so that a headless machine can be authorised for it. Nobody owns it. */
const MACHINE_ALIAS_DOMAIN = '@machine.gugu.invalid'

/** The account's email as a person may see it: none for a phone account, whether GoTrue answers '' or the alias. */
export function accountEmail(email: string | null | undefined): string {
  return email && !email.endsWith(MACHINE_ALIAS_DOMAIN) ? email : ''
}
