import { useCallback, useId } from 'react'
import type { IdentityDetailProps } from '@gugu/edition-api/contract/renderer'
import { readShellSlots } from '@/lib/shellSlots'

/** Session views have a separate React root. Let the account shell supply the content. */
export function IdentityDetailSlot({ id, placement, name }: { id?: string; placement: IdentityDetailProps['placement']; name?: string }) {
  const targets = readShellSlots()?.identityDetails
  const key = useId() + ':' + placement + ':' + id
  const attach = useCallback((node: HTMLSpanElement | null) => {
    targets?.setSlot(key, node, name)
  }, [targets, key, name])
  return targets && id ? <span ref={attach} data-identity-detail={placement} data-identity={id} className="contents" /> : null
}
