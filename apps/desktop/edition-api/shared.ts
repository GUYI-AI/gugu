// What edition code may use from the product in any process: no React, no Node.
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'
export type { DataClient, SharedEdition, WrapDataClient } from './contract/shared'
export { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
export { capabilityOffered } from '@gugu/core/cloud/optionalServices'
export type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'

declare const __GUGU_TIER__: string | undefined
/** The link scheme this build registers, from its tier (baked in at build time). */
export const buildLinkScheme = (): string => guguLinkScheme({ tier: typeof __GUGU_TIER__ === 'string' ? __GUGU_TIER__ : undefined, devLaunch: false })
