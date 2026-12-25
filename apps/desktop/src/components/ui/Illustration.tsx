import { useEffect, useRef } from 'react'
import { cn } from '@/lib/cn'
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

/**
 * A decorative dot drawing for an empty page (aria-hidden, no tab stop). Still until tapped; three taps come back to the start.
 * The box is 160 × 104 with a 115–128 px figure in it; it gives way when its column runs out of height.
 */
export function Illustration({ name, className }: { name: keyof typeof PATTERNS; className?: string }) {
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
  return <div ref={host} aria-hidden data-illustration={name} className={cn('gg-illustration relative -mb-2.5 aspect-[160/104] min-h-0 w-[160px]', className)}>
    <canvas ref={canvas} className="absolute block" />
  </div>
}
