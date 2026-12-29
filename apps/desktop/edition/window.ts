import type { WindowEdition } from '@gugu/edition-api/contract/window'

export const edition: WindowEdition = { register: () => ({ identityChanged: () => {} }) }
