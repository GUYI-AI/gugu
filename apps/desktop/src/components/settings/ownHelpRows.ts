import { edition } from '@gugu/edition/renderer'

const none: NonNullable<typeof edition.settings.useHelpRows> = () => []
/** What the account's organization added to the help page. On the phone the page is there only for these. */
export function useOwnHelpRows() {
  // Read when drawn: the edition draws the help page itself, so it may not be there yet as this file loads.
  const useRows = edition.settings.useHelpRows ?? none
  return useRows()
}
