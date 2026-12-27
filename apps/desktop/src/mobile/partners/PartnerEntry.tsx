import { useState, type ReactNode } from 'react'
import { useLongPress } from '@/hooks/useLongPress'
import { CategoryPicker } from '@/components/contacts/CategoryPicker'
import { ct, rowKeyActivate } from '@/components/contacts/contactsPanelStyles'
import { ListRow } from '@/components/ui/ListRow'

/** The same long press on the directory, a device's chats and a private group. */
export function PartnerEntry({ member, title, avatar, open, testId }: {
  member: string
  title: string
  avatar: ReactNode
  open: () => void
  testId: string
}) {
  const [choosing, setChoosing] = useState(false)
  const press = useLongPress(() => setChoosing(true))
  return <>
    <ListRow mobile role="button" tabIndex={0} data-testid={testId} leading={avatar} title={title}
      {...press} onContextMenu={event => { event.preventDefault(); setChoosing(true) }}
      onClick={open} onKeyDown={rowKeyActivate(open)} />
    {choosing && <CategoryPicker members={[member]} onClose={() => setChoosing(false)}
      heading={<div className="flex items-center gap-2">{avatar}<span className="truncate">{title}</span><span className="shrink-0">· {ct('categories.add')}</span></div>} />}
  </>
}
