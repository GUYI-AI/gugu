import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { Avatar } from './Avatar'
import { Unknown } from './ui/Unknown'

/**
 * An agent's face on a surface drawn before the agent has one (gugu-dev#2304): an agent is given its 咕咕 identity while
 * the host prepares the task that created it, so anything drawn from the send — its sidebar row, the card that says who
 * a piece of work is assigned to — has no face to draw at first, and no id to draw one from.
 *
 * Until then the place holds what every value not read yet holds: `<Unknown>`, round and the size of the face
 * (@@@placeholder-reveal — nothing for 150 ms, so an identity that lands sooner leaves nothing drawn in between, then a
 * slow fade). The face then arrives in that same place, fading in over `--dur-fast` (`.gg-face-in`); ❌ growing, sliding,
 * or a face drawn from something else swapped for the real one — each of those reads as the row changing rather than as
 * its face arriving, and the row around it must not move at all.
 */
export function AgentFace({ agentUserId, name, size }: {
  /** The agent, or null while the host has not minted its identity yet. */
  agentUserId: string | null
  /** What the face stands for until it has a picture (its letter and colour). */
  name: string
  /** The face's size in px, as the surface draws every other face beside it. */
  size: number
}) {
  const identity = useAvatarIdentity(agentUserId ?? '')
  if (!agentUserId) return <Unknown className="rounded-full" style={{ height: size, width: size }} />
  return (
    <span className="gg-face-in inline-block">
      <Avatar name={name} avatarUrl={identity?.avatar ?? null} seed={agentUserId} size={size} isAgent />
    </span>
  )
}
