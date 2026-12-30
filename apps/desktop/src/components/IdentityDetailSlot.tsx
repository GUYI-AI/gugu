import { useCallback, useId } from 'react'
import type { IdentityDetailProps } from '@gugu/edition-api/contract/renderer'
import { readShellSlots } from '@/lib/shellSlots'

export const IDENTITY_SLOT = 'identity-detail:'

/** Session views have a separate React root. Let the account shell supply the content. */
export function IdentityDetailSlot({ id, placement, name }: { id?: string; placement: IdentityDetailProps['placement']; name?: string }) {
  const key = IDENTITY_SLOT + useId() + ':' + placement + ':' + id
  const attach = useCallback((node: HTMLSpanElement | null) => {
    readShellSlots()?.setSlot(key, node, name)
  }, [key, name])
  return id ? <span ref={attach} data-identity-detail={placement} data-identity={id} className="contents" /> : null
}
