import { useState, type MouseEventHandler, type ReactNode } from 'react'
import { useLongPress } from '@/hooks/useLongPress'
import { CategoryPicker } from './CategoryPicker'
import { ct } from './contactsPanelStyles'

export type CategoryGesture = ReturnType<typeof useLongPress> & { onContextMenu: MouseEventHandler }

/** Phone directory rows share a long press without changing the row or its normal tap. */
export function CategoryPress({ member, title, avatar, children }: {
  member: string
  title: string
  avatar: ReactNode
  children: (gesture: CategoryGesture) => ReactNode
}) {
  const [choosing, setChoosing] = useState(false)
  const press = useLongPress(() => setChoosing(true))
  return <>
    {children({ ...press, onContextMenu: event => { event.preventDefault(); setChoosing(true) } })}
    {choosing && <CategoryPicker members={[member]} onClose={() => setChoosing(false)}
      heading={<div className="flex items-center gap-2">{avatar}<span className="truncate">{title}</span><span className="shrink-0">· {ct('categories.add')}</span></div>} />}
  </>
}
