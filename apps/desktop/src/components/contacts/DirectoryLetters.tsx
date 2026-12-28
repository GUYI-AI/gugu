import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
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
  return <div className="flex min-w-0" data-directory-letters="" data-desktop-directory={!mobile || undefined}>
    <div className="min-w-0 flex-1">
      {sections.map(({ letter, items: rows }) => (
        <div key={letter} data-directory-section={letter} data-pinned={letter === PINNED_CONTACTS_SECTION || undefined}
          ref={node => { if (node) targets.current.set(letter, node); else targets.current.delete(letter) }}>
          <SectionLabel className={mobile ? '!mt-3 border-b border-[var(--border)] !text-[var(--live-fg)]' : undefined}>
            {letter === PINNED_CONTACTS_SECTION ? ct('categories.pinned') : letter}
          </SectionLabel>
          {mobile ? rows.map(render) : <ContactsGrid single>{rows.map(render)}</ContactsGrid>}
        </div>
      ))}
    </div>
    {letters.length > 0 && (mobile
      ? <div className="sticky top-2 flex max-h-[70vh] flex-col self-start overflow-y-auto" role="group" aria-label={ct('panel.jumpToLetter')}>
          <ContactsAzIndex inline mobile present={new Set(letters)} onPick={letter => targets.current.get(letter)?.scrollIntoView({ block: 'start' })} />
        </div>
      : <DesktopIndex alphabet={letters.join('')} targets={targets} />)}
  </div>
}

/** Keep scroll updates inside the index. Long directories can have hundreds of contact rows. */
function DesktopIndex({ alphabet, targets }: { alphabet: string; targets: RefObject<Map<string, HTMLDivElement>> }) {
  const letters = useMemo(() => alphabet.split(''), [alphabet])
  const index = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<string>()
  const pickedAt = useRef<number | null>(null)
  const body = () => index.current?.closest<HTMLElement>('[data-contacts-body]')
  const pick = (letter: string) => {
    const pane = body()
    const target = targets.current.get(letter)
    if (!pane || !target) return
    pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top
    // Several letters at the end can share a scroll position. Keep the chosen one until the list actually moves.
    pickedAt.current = pane.scrollTop
    setCurrent(letter)
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) target.animate?.([{ backgroundColor: 'var(--selected)' }, { backgroundColor: 'transparent' }], { duration: 650 })
  }

  useLayoutEffect(() => {
    const pane = body()
    if (!pane) return
    const update = () => {
      if (pickedAt.current !== null && Math.abs(pane.scrollTop - pickedAt.current) < 1) return
      pickedAt.current = null
      const top = pane.getBoundingClientRect().top
      const atEnd = pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1
      const active = atEnd ? letters[letters.length - 1] : letters.find(letter => {
        const target = targets.current.get(letter)
        return target && target.getBoundingClientRect().bottom > top + 1
      })
      setCurrent(active)
    }
    const resize = () => { pickedAt.current = null; update() }
    resize()
    pane.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : undefined
    observer?.observe(pane)
    return () => { observer?.disconnect(); pane.removeEventListener('scroll', update) }
  }, [letters, targets])

  useLayoutEffect(() => {
    const rail = index.current
    const active = rail?.querySelector<HTMLElement>('[aria-current="location"]')
    if (!rail || !active) return
    const button = active.getBoundingClientRect()
    const box = rail.getBoundingClientRect()
    if (button.top < box.top) rail.scrollTop += button.top - box.top
    else if (button.bottom > box.bottom) rail.scrollTop += button.bottom - box.bottom
  }, [current])

  return <div ref={index} className="gg-directory-index" role="group" aria-label={ct('panel.jumpToLetter')}
    style={{ top: `max(4px, 50% - ${letters.length * 14}px)` }}>
    <ContactsAzIndex inline mobile={false} present={new Set(letters)} current={current} onPick={pick} />
  </div>
}
