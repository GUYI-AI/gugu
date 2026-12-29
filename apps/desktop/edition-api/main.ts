// What edition code may use from the product in the main process. An edition imports nothing else from it,
// so removing or renaming a name here turns the public CI red. Add a name when an edition needs it.
export { FundingError } from '../electron/funding-error'
export { hostCopy, hostLocaleStore } from '../electron/host-locale-store'
export { createLogger } from '../electron/lib/logger'
export type { CatalogTool } from '../electron/mcp/gugu-catalog-tools'
export { describeWindow, parseRows } from '../electron/mcp/list-window.mjs'
export { lockLocalFile } from '../electron/sessionpage/host-api/lockfile'
export { type RuntimeAuth, type RuntimeAuthProvider, atomicWriteText } from '@gugu/core'
export { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
export { capabilityOffered } from '@gugu/core/cloud/optionalServices'
export type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
export { anySignal } from '@gugu/core/shared/anySignal'
export { egress } from '@gugu/core/shared/egress'
