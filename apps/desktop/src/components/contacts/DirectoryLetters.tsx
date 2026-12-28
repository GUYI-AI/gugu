import { useRef, type ReactNode } from 'react'
import { groupByInitial, PINNED_CONTACTS_SECTION } from '@/lib/contactsListSort'
import { ContactsAzIndex } from './ContactsLetterPicker'
import { ct } from './contactsPanelStyles'
import { ContactsGrid } from './ContactsGrid'
import { SectionLabel } from '../ui/SectionLabel'

/** The two phone lists have separate indexes. A letter always belongs to the list beside it. */
export function DirectoryLetters<T>({ items, name, render, pinned, mobile = false }: {
  items: readonly T[]
  name: (item: T) => string
  render: (item: T) => ReactNode
  pinned?: (item: T) => boolean
  mobile?: boolean
}) {
  const targets = useRef(new Map<string, HTMLDivElement>())
  if (!items.length) return null
  const sections = groupByInitial(items, name, pinned)
  const letters = sections.map(section => section.letter).filter(letter => letter !== PINNED_CONTACTS_SECTION)
  const pick = (letter: string) => targets.current.get(letter)?.scrollIntoView({ block: 'start' })
  return <div className="flex min-w-0" data-directory-letters="">
    <div className="min-w-0 flex-1">
      {sections.map(({ letter, items: rows }) => (
        <div key={letter} ref={node => { if (node) targets.current.set(letter, node); else targets.current.delete(letter) }}>
          <SectionLabel className="!mt-3 border-b border-[var(--border)] !text-[var(--live-fg)]">
            {letter === PINNED_CONTACTS_SECTION ? ct('categories.pinned') : letter}
          </SectionLabel>
          {mobile ? rows.map(render) : <ContactsGrid>{rows.map(render)}</ContactsGrid>}
        </div>
      ))}
    </div>
    {letters.length > 0 && <div className="sticky top-2 flex max-h-[70vh] flex-col self-start overflow-y-auto" role="group" aria-label={ct('panel.jumpToLetter')}>
      <ContactsAzIndex inline mobile={mobile} present={new Set(letters)} onPick={pick} />
    </div>}
  </div>
}
