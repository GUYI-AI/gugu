// What edition code may use from the product in any process: no React, no Node.
export type { DataClient, SharedEdition, WrapDataClient } from './contract/shared'
export { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
export { capabilityOffered } from '@gugu/core/cloud/optionalServices'
export type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
