import { i18n } from '@/i18n'

/** The person kept the account shown, its tasks running; the one just signed in is in the account menu for later. */
export class AccountKeptError extends Error {
  override readonly name = 'AccountKeptError'
  constructor() { super(i18n.t('shell.spaceKept', { ns: 'main' })) }
}
