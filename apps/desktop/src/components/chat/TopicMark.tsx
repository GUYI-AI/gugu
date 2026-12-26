import { Hash, MessageSquare } from '@/lib/icons'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import { Avatar, AVATAR_PX, type AvatarProps } from '../Avatar'

/** A topic wears its source conversation's face with a # in the corner. A source this window does not know of leaves the
 *  plain message disc. */
export function TopicMark({ sourceId, size = 'sm' }: { sourceId?: string | null; size?: AvatarProps['size'] }) {
  const source = useChatSummariesSelect(rows => sourceId ? rows.get(sourceId) : undefined)
  const px = typeof size === 'number' ? size : AVATAR_PX[size]
  const direct = source?.kind === 'dm'
  const seed = direct ? source.peerUserId : sourceId
  if (!source || !seed) {
    // The viewBox pads the glyph to half of the disc.
    return <MessageSquare size={px} viewBox="-12 -12 48 48" className="shrink-0 rounded-full bg-[var(--topic-mark-bg)] text-[var(--topic-mark-fg)]" />
  }
  return (
    <span aria-hidden data-topic-face="" className="relative inline-flex shrink-0">
      <Avatar variant={direct ? 'default' : 'group'} seed={seed} name={source.alias || source.name || ''} avatarUrl={source.avatar} size={px} />
      <span className="absolute bottom-0 right-0 grid size-1/2 min-h-2.5 min-w-2.5 place-items-center rounded-full bg-[var(--topic-hash)] text-[var(--color-white)]">
        <Hash className="size-[72%]" strokeWidth={3} />
      </span>
    </span>
  )
}

/** A topic in a pick list: the phone keeps its bare glyph. */
export function PickedTopic({ sourceId, size }: { sourceId?: string | null; size?: AvatarProps['size'] }) {
  return useMobileShell() ? <MessageSquare size={13} className="shrink-0 self-center text-[var(--faint-fg)]" />
    : <TopicMark sourceId={sourceId} size={size} />
}
