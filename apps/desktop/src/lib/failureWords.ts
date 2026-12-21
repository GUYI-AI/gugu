import { transferBudgetText } from './files/transferBudgetText'
import { messageForUser, serverDenial } from './userFacingError'

/** An error's own words, as raised: what a failure line says. */
export function rawError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** What a failure says: the error as raised; a refusal Gugu's server names by its code is Gugu's own, in Gugu's words. */
export function failureWords(error: unknown): string {
  return transferBudgetText(error) ?? (serverDenial(error) ? messageForUser(error) : rawError(error))
}
