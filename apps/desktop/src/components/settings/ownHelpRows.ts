import { edition } from '@gugu/edition/renderer'

const none: NonNullable<typeof edition.settings.useHelpRows> = () => []
/** What the account's organization added to the help page. On the phone the page is there only for these. */
export const useOwnHelpRows = edition.settings.useHelpRows ?? none
