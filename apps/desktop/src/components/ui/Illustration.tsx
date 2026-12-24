import { useEffect, useRef } from 'react'
import { cn } from '@/lib/cn'
import { brandViews, useBrand } from '@/lib/brand-react'
import { mountDotArt } from './dotArt'
import './illustration.css'

/** Each drawing loads with the page that shows it. */
const PATTERNS = {
  'add-contact': () => import('@/assets/illustrations/add-contact.json'),
  'expert-empty': () => import('@/assets/illustrations/expert-empty.json'),
  'feedback-thanks': () => import('@/assets/illustrations/feedback-thanks.json'),
  'join-group': () => import('@/assets/illustrations/join-group.json'),
  'new-task': () => import('@/assets/illustrations/new-task.json'),
  'no-agents': () => import('@/assets/illustrations/no-agents.json'),
  'no-match': () => import('@/assets/illustrations/no-match.json'),
  'no-messages': () => import('@/assets/illustrations/no-messages.json'),
  'no-notifications': () => import('@/assets/illustrations/no-notifications.json'),
  'no-requests': () => import('@/assets/illustrations/no-requests.json'),
  'no-tasks': () => import('@/assets/illustrations/no-tasks.json'),
}

type IllustrationProps = { name: keyof typeof PATTERNS; className?: string; plain?: boolean }
const BOX = 'relative -mb-2.5 aspect-[160/104] min-h-0 w-[160px]'

/** An empty page's picture: ours, the organization's in the same box, or none. `plain`: ours whatever the brand (a preview of it). */
export function Illustration({ name, className, plain }: IllustrationProps) {
  const stored = useBrand(), own = plain ? null : stored, { EmptyPicture } = brandViews()
  if (own?.emptyBare) return null
  const drawing = <Drawing name={name} className={className} />
  return own && EmptyPicture ? <EmptyPicture className={cn(BOX, className)} fallback={drawing} /> : drawing
}

/**
 * A decorative dot drawing for an empty page (aria-hidden, no tab stop). Still until tapped; three taps come back to the start.
 * The box is 160 × 104 with a 115–128 px figure in it; it gives way when its column runs out of height.
 */
function Drawing({ name, className }: IllustrationProps) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let left = false
    let unmount: (() => void) | undefined
    void PATTERNS[name]().then(({ default: pattern }) => {
      if (!left) unmount = mountDotArt(host.current!, canvas.current!, pattern)
    })
    return () => { left = true; unmount?.() }
  }, [name])
  return <div ref={host} aria-hidden data-illustration={name} className={cn('gg-illustration', BOX, className)}>
    <canvas ref={canvas} className="absolute block" />
  </div>
}
