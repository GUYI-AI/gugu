import { useEffect, useRef, useState } from 'react'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { faceImageUrl, identityFace } from '@/lib/identityFace'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { Avatar } from './Avatar'
import { Unknown } from './ui/Unknown'

/**
 * An agent's face on a surface drawn before the agent has one (gugu-dev#2304): an agent is given its 咕咕 identity while
 * the host prepares the task that created it, so anything drawn from the send — its sidebar row, the card that says who
 * a piece of work is assigned to — has no face to draw at first, and no id to draw one from.
 *
 * Until then the place holds what every value not read yet holds: `<Unknown>`, round and the size of the face, drawn from
 * the row's first frame (`.gg-unknown-now`, not @@@placeholder-reveal's 150 ms wait and slow fade: an identity is never
 * minted that fast, so the wait only left the slot empty for ~0.6 s, gugu-dev#2337). The face then arrives in that same
 * place, fading in over `--dur-fast` (`.gg-face-in`); ❌ growing, sliding,
 * or a face drawn from something else swapped for the real one — each of those reads as the row changing rather than as
 * its face arriving, and the row around it must not move at all.
 *
 * @@@face-has-pixels — there is never a frame with neither, and the placeholder is never taken away early. Two things
 * hold that: the face is only drawn once its picture can be painted (`Avatar` draws a picture as a bare `<img>`, whose
 * element is in the DOM a frame or more before the bytes are decoded), and it is drawn *over* the placeholder, which
 * stays until the face has finished fading in. Swapping on the id alone left the place empty in between (设计 B, 12-06:
 * a faint placeholder at +328 ms, nothing at all at +363 ms, the face at +381 ms).
 */
export function AgentFace({ agentUserId, name, size, status }: {
  /** The agent, or null while the host has not minted its identity yet. */
  agentUserId: string | null
  /** What the face stands for until it has a picture (its letter and colour). */
  name: string
  /** The agent's status, marked on the face's corner. */
  status?: AgentDisplayStatus
  /** The face's size in px, as the surface draws every other face beside it. */
  size: number
}) {
  const identity = useAvatarIdentity(agentUserId ?? '')
  const picture = identity?.avatar ?? null
  // Wait for the actual WebP or upload, never a retired preset that Avatar will not display.
  const url = agentUserId ? faceImageUrl(identityFace({ id: agentUserId, avatar: picture, type: 'agent' }), 'agent placeholder') : null
  const paintable = usePaintable(url)
  const shown = agentUserId !== null && paintable
  const [arrived, setArrived] = useState(false)
  const fading = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    const node = fading.current
    if (!shown || !node) return
    // Reduced motion has the face appear rather than fade (`.gg-face-in` is `animation: none` there), and announces no
    // end: the placeholder behind it goes at once instead.
    if (!fades()) { setArrived(true); return }
    const done = () => setArrived(true)
    node.addEventListener('animationend', done)
    return () => node.removeEventListener('animationend', done)
  }, [shown])

  // The face sizes the box, in flow, and the placeholder covers it — the geometry is classes, ❌ inline style (@@@ui-ruler).
  // Both are positioned, so they paint in source order: the placeholder first, the face fading in over it.
  // Before provisioning reserve the same box, without picking a face from a temporary id or name.
  return (
    <span className="relative inline-flex">
      {shown && arrived ? null : <Unknown className="gg-unknown-now absolute inset-0 h-full w-full rounded-full" />}
      {/* `flex`: the face is an inline image, and a line box around it is ~5px taller than the face. That height
          reaches the placeholder through the container, and `rounded-full` on a 40x45 box is an ellipse whose
          bottom edge shows under the face as a pale crescent (设计 12-06). A flex box is exactly the face. */}
      <span ref={fading} data-agent-face={shown ? 'drawn' : 'waiting'} className={shown ? 'relative flex gg-face-in' : 'flex invisible'}>
        {agentUserId ? <Avatar name={name} avatarUrl={picture} seed={agentUserId} size={size} isAgent agentStatus={status} /> : <svg aria-hidden width={size} height={size} />}
      </span>
    </span>
  )
}

/** Whether what goes here can be painted now: nothing to load, or the picture is decoded (one that fails still paints its empty face). */
function usePaintable(url: string | null): boolean {
  const [decoded, setDecoded] = useState<string | null>(null)
  useEffect(() => {
    if (url === null) return
    let live = true
    const image = new Image()
    const done = () => { if (live) setDecoded(url) }
    // decode() says the picture can be painted in the next frame, which is what the place is waiting for. Where there is
    // none (jsdom, so every test that draws a face), loading it is as close as that environment gets.
    if (typeof image.decode !== 'function') image.onload = image.onerror = done
    image.src = url
    if (typeof image.decode === 'function') void image.decode().then(done, done)
    return () => { live = false }
  }, [url])
  return url === null || decoded === url
}

/** Whether the face fades in at all: reduced motion has it appear (tokens.css, `.gg-face-in`). */
function fades(): boolean {
  return typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches
}
