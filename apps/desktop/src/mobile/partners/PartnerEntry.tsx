import type { ReactNode } from 'react'
import { CategoryPress } from '@/components/contacts/CategoryPress'
import { rowKeyActivate } from '@/components/contacts/contactsPanelStyles'
import { ListRow } from '@/components/ui/ListRow'

export function PartnerEntry({ member, title, avatar, open, testId }: {
  member: string
  title: string
  avatar: ReactNode
  open: () => void
  testId: string
}) {
  return <CategoryPress member={member} title={title} avatar={avatar}>
    {press => <ListRow mobile role="button" tabIndex={0} data-testid={testId} leading={avatar} title={title}
      {...press} onClick={open} onKeyDown={rowKeyActivate(open)} />}
  </CategoryPress>
}
