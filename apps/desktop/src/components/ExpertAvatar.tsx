import { Avatar } from './Avatar'
import { expertFace } from '../lib/expertFace'
import type { Expert } from '../lib/experts'

/** An expert's face: the picture saved with it, else the market's portrait, else the default agent face. */
export function ExpertAvatar({ expert, size }: { expert: Pick<Expert, 'id' | 'slug' | 'name' | 'avatar'>; size: number }) {
  return (
    <div data-expert-avatar className="flex flex-none" onDragStart={event => event.preventDefault()}>
      <Avatar name={expert.name} seed={expert.id} avatarUrl={expert.avatar ?? expertFace(expert.slug)?.portrait} isAgent size={size} />
    </div>
  )
}
