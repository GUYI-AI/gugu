import { Hash, MessageSquare } from '@/lib/icons'
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import { Avatar, AVATAR_PX, type AvatarProps } from '../Avatar'

/** A topic keeps the source's face even when the picker excludes that source as a destination. */
export function TopicMark({ sourceId, size = 'sm' }: { sourceId?: string | null; size?: AvatarProps['size'] }) {
  const source = useChatSummariesSelect(rows => sourceId ? rows.get(sourceId) : undefined)
  const px = typeof size === 'number' ? size : AVATAR_PX[size]
  const direct = source?.kind === 'dm'
  const seed = direct ? source.peerUserId : sourceId
  if (!source || !seed) return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-[var(--topic-mark-bg)] text-[var(--topic-mark-fg)]" style={{ width: px, height: px }}>
      <MessageSquare size={Math.round(px / 2)} />
    </span>
  )
  const badge = Math.max(10, Math.round(px * 0.5))
  return (
    <span aria-hidden data-topic-face="" className="relative inline-flex shrink-0">
      <Avatar variant={direct ? 'default' : 'group'} seed={seed} name={source.alias || source.name || ''} avatarUrl={source.avatar} size={px} />
      <span className="absolute bottom-0 right-0 grid place-items-center rounded-full bg-[var(--topic-hash)] text-white" style={{ width: badge, height: badge }}>
        <Hash size={Math.round(badge * 0.72)} strokeWidth={3} />
      </span>
    </span>
  )
}
