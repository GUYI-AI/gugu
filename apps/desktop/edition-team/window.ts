import type { WindowEdition } from '@gugu/edition-api/contract/window'
import { teamHostCopy } from './main/copy'
import { registerTeamPaymentHost } from './main/payment-host'

export const edition: WindowEdition = {
  register: ({ auth, getWindow }) => registerTeamPaymentHost({ auth, getWindow, title: () => teamHostCopy().paymentTitle }),
}
