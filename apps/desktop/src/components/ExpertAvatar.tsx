import { Avatar } from './Avatar'
import type { Expert } from '../lib/experts'

/** An expert's face: its picture, else the default agent face. */
export function ExpertAvatar({ expert, size }: { expert: Pick<Expert, 'id' | 'name' | 'avatar'>; size: number }) {
  return (
    <div data-expert-avatar className="flex flex-none" onDragStart={event => event.preventDefault()}>
      <Avatar variant="expert" name={expert.name} seed={expert.id} avatarUrl={expert.avatar} isAgent size={size} />
    </div>
  )
}
