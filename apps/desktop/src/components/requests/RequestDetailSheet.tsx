import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { Avatar } from '../Avatar'
import { Sheet } from '../ui/Sheet'
import { DrawerBack } from '../contacts/ContactsPageFrame'
import { useDrawerPortal } from '../contacts/contactsDrawer'
import { nameClampClass } from '../contacts/contactsPanelStyles'
import { useContactAliases } from '@/hooks/useContactAliases'
import { cn } from '@/lib/cn'
import { shownAs } from '@/lib/contactDisplayName'

type RequestPeer = Pick<ContactUser, 'id' | 'display_name' | 'avatar' | 'gugu_number' | 'type'>

// 「新的请求」点开一行:这条请求是谁、说明、完整附言;底部与那一行同样的操作或状态。
export function RequestDetailSheet({ peer, context, message, footer, onClose }: {
  peer: RequestPeer
  context: string
  message: string | null
  footer: ReactNode
  onClose: () => void
}) {
  const { t } = useTranslation('contacts')
  const name = shownAs(peer.display_name, useContactAliases()[peer.id])
  // 桌面通讯录右边那一列抽屉(与分组页点开联系人同一列);手机整页没有抽屉,照旧是底部弹层。
  const drawer = useDrawerPortal(onClose)
  const body = (
    <div className="flex min-h-0 flex-col gap-4 px-5 pb-5 pt-6">
      <div className="flex items-center gap-3">
        <Avatar name={name} avatarUrl={peer.avatar} seed={peer.id} size="lg" isAgent={peer.type === 'agent'} />
        <div className="min-w-0">
          <div className={cn(nameClampClass, 'text-[length:var(--font-title)] font-semibold text-[var(--fg)]')} title={name}>{name}</div>
          {peer.gugu_number == null ? null : (
            <div className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('friendSearch.guguNumberValue', { number: peer.gugu_number })}</div>
          )}
        </div>
      </div>
      <div className="text-[length:var(--font-body)] text-[var(--text-secondary)]">{context}</div>
      {message ? (
        <p className="m-0 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--radius-control)] bg-[var(--muted)] px-3 py-[10px] text-[length:var(--font-body)] text-[var(--fg)]">{message}</p>
      ) : null}
      <div className="flex items-center justify-end gap-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{footer}</div>
    </div>
  )
  // In the drawer it has no header of its own: it starts under the row its back sits in.
  if (drawer) return drawer(<div data-testid="request-detail" className="flex min-h-0 flex-1 flex-col !pt-[calc(var(--spacing-2xl)+var(--control-h-lg)+var(--spacing-md))]">{body}<DrawerBack onBack={onClose} /></div>)
  return (
    <Sheet onClose={onClose} ariaLabel={name} testId="request-detail" desktopWidth="min(400px, 100%)" mobileFitContent>
      {body}
    </Sheet>
  )
}
