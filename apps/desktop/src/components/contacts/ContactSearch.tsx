// 通讯录行里的三个小件:群头像、勾选圈、命中高亮。
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { Check } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { graphemes } from '@shared/core/search'
import { Avatar } from '../Avatar'

export function ContactGroupAvatar({ group, size }: { group: ContactGroupChat; size: 'sm' | 'md' | 'lg' | number }) {
  return <Avatar name={groupDisplayName(group)} avatarUrl={group.avatar_url} seed={group.id} variant="group" size={size} />
}

export function SelectionCheckbox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid h-[var(--avatar-xs)] w-[var(--avatar-xs)] shrink-0 self-center place-items-center rounded-full border !mr-2 text-[var(--primary-fg)]',
        checked ? 'border-[var(--primary)] bg-[var(--primary)]' : 'border-[var(--border-strong)] bg-transparent',
      )}
    >
      {checked ? <Check size={12} /> : null}
    </span>
  )
}

/** 命中的字满墨、其余降到 muted:靠前景填充度区分,不加粗、不换色相。 */
export function Marked({ text, hits }: { text: string; hits: number[] }) {
  if (hits.length === 0) return <>{text}</>
  const on = new Set(hits)
  const runs: { at: number; hit: boolean; text: string }[] = []
  for (const { segment, index } of graphemes.segment(text)) {
    const last = runs.at(-1)
    if (last && last.hit === on.has(index)) last.text += segment
    else runs.push({ at: index, hit: on.has(index), text: segment })
  }
  return <>{runs.map((run) => <span key={run.at} className={run.hit ? 'text-[var(--fg)]' : 'text-[var(--muted-fg)]'}>{run.text}</span>)}</>
}
