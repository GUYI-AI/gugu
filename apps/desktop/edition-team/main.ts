import type { MainEdition } from '@gugu/edition-api/contract/main'
import { funding } from './main/model-funding'
import { tools } from './main/tools-host'

export const edition: MainEdition = { id: 'team', funding, tools }
