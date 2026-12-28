import { updateOwnSettingsKey } from '../ownSettings'
import { replica } from '../replica'
import { identityDb } from '../supabase'

/** The account's own switch for @@@invite-confirm: a key of its `user` settings row, which the database reads (identity.sandbox_rule_on). */
const KEY = 'sandbox_rule'
export const sandboxRuleOn = (config: Record<string, unknown>) => config[KEY] === true
export const writeSandboxRule = (userId: string, on: boolean) => updateOwnSettingsKey(userId, 'user', KEY, () => on)

/**
 * Whether an organization the account belongs to turned the rule on: it then holds whatever the account's own switch
 * says. null: this server has no sandbox rule (@@@server-without-sandbox-rule), so there is no switch to show.
 */
export const sandboxRuleRequired = replica({
  name: 'sandboxRuleRequired',
  scope: 'account',
  read: async () => {
    const { data, error } = await identityDb.rpc('sandbox_rule_required')
    if (error?.code === 'PGRST202') return null
    if (error) throw new Error(error.message)
    if (typeof data !== 'boolean') throw new Error('sandbox_rule_required returned no boolean')
    return data
  },
})
