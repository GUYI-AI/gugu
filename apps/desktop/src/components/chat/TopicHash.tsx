import { Hash } from '@/lib/icons'

/** A topic listed under its own conversation: that face would repeat on every row, so only a faint # leads the name.
 *  `box`: the width the list's other rows give their faces. */
export function TopicHash({ box = 18 }: { box?: number }) {
  return <span aria-hidden data-topic-hash="" className="grid h-[18px] shrink-0 place-items-center text-[var(--faint-fg)]" style={{ width: box }}><Hash size={14} /></span>
}
