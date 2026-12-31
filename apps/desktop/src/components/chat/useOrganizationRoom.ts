import { edition } from '@gugu/edition/renderer'
import type { OrganizationRoom } from '@gugu/edition-api/contract/renderer'

const none = (): OrganizationRoom | null => null

/** What the organization adds to this group (its Agents, and the question before outsiders come in); null when nothing. */
export const useOrganizationRoom: NonNullable<typeof edition.directory.useRoom> = (...asked) =>
  // The edition is one object for the life of the app: the same hook on every render.
  (edition.directory.useRoom ?? none)(...asked)
