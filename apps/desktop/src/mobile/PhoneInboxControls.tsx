import { PhoneOwnServerButton } from '@/pages/login/OwnServer'
import { NotConnected } from '@/components/connection/LinkDown'
import { FilterControls } from '@renderer/features/sidebar/sidebar-conversation-filters'

export function PhoneInboxTitle() {
  return (
    <span className="gg-phone-inbox-title">
      <FilterControls phone />
      <PhoneOwnServerButton />
      <NotConnected />
    </span>
  )
}
