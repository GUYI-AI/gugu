import { Hash, MessageSquare } from '@/lib/icons'
import { groupAvatarColors } from '@gugu/core/shared/ui/groupAvatar'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useAvatarTheme } from '@/lib/avatarTheme'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import { cn } from '@/lib/cn'
import { Avatar, AVATAR_PX, type AvatarProps } from '../Avatar'

/** The message glyph `glyph` px wide in the middle of a `px` box: the viewBox pads its 24 units. */
function CentredGlyph({ px, glyph, className }: { px: number; glyph: number; className: string }) {
  const pad = 12 * (px / glyph - 1)
  return <MessageSquare size={px} viewBox={`${-pad} ${-pad} ${24 + 2 * pad} ${24 + 2 * pad}`} className={cn('shrink-0', className)} />
}

/** A topic wears its source conversation's face with a # in the corner. The phone, and a source this window does not know
 *  of, keep the plain message disc. */
export function TopicMark({ sourceId, size = 'sm', glyph }: { sourceId?: string | null; size?: AvatarProps['size']; glyph?: number }) {
  const mobile = useMobileShell()
  const theme = useAvatarTheme()
  const source = useChatSummariesSelect(rows => sourceId ? rows.get(sourceId) : undefined)
  const px = typeof size === 'number' ? size : AVATAR_PX[size]
  const direct = source?.kind === 'dm'
  const seed = direct ? source.peerUserId : sourceId
  // A 1:1 carries no picture of its own: it is the peer's.
  const peer = useAvatarIdentity(direct ? source.peerUserId ?? '' : '')
  // The plain disc's glyph is half of it unless told otherwise.
  if (mobile || !source || !seed) return <CentredGlyph px={px} glyph={glyph ?? px / 2} className="rounded-full bg-[var(--topic-mark-bg)] text-[var(--topic-mark-fg)]" />
  return (
    <span aria-hidden data-topic-face="" className="relative inline-flex shrink-0">
      <Avatar variant={direct ? 'default' : 'group'} seed={seed} name={source.alias || source.name || ''} avatarUrl={direct ? peer?.avatar : source.avatar} size={px} />
      <svg data-topic-badge="" viewBox="0 0 24 24" className="absolute bottom-0 right-0 size-2/5 min-h-2.5 min-w-2.5 text-[var(--color-white)]">
        <circle cx="12" cy="12" r="12" fill={groupAvatarColors(seed, theme).badge} />
        <Hash x="3.36" y="3.36" size={17.28} strokeWidth={3} />
      </svg>
    </span>
  )
}

/** A topic listed under its own conversation: that face would repeat on every row, so only a faint # leads the name. */
export function TopicHash() {
  return <span aria-hidden data-topic-hash="" className="grid size-[18px] shrink-0 place-items-center text-[var(--faint-fg)]"><Hash size={14} /></span>
}

/** A topic in a pick or search list: the phone keeps its bare glyph, centred in a `box`-wide column where the list lines
 *  its faces up. */
export function PickedTopic({ sourceId, size, box }: { sourceId?: string | null; size?: AvatarProps['size']; box?: number }) {
  if (!useMobileShell()) return <TopicMark sourceId={sourceId} size={size} />
  if (!box) return <MessageSquare size={13} className="shrink-0 self-center text-[var(--faint-fg)]" />
  return <CentredGlyph px={box} glyph={13} className="text-foreground/45" />
}
