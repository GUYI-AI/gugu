import { Fragment, useId, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { isImeComposing } from '@/lib/ime'
import { ChevronRight } from '@/lib/icons'
import type { PickedSection, PickItem } from '@/lib/pick/pickSections'
import { useRevealSelected } from '@renderer/features/global-search/search-panel-parts'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { SectionLabel } from '../ui/SectionLabel'

// The chat list's 「更多话题」 row (TopicSubRows), on the rail its topics stand on (`.gg-topic-subrows`).
const MORE_STYLE: CSSProperties = { width: '100%', justifyContent: 'flex-start', color: 'var(--text-secondary)' }

/** Selection and disclosure are siblings: opening topics never picks the chat, even in single-select sheets. */
function TopicGroup({ id, row, children }: { id: string; row: ReactNode; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  const topicsId = useId()
  const { translate } = useSessionMessages()
  return <>
    <div className="flex items-center">
      <div className="min-w-0 flex-1">{row}</div>
      <IconButton data-pick-disclosure={id} aria-expanded={expanded} aria-controls={topicsId}
        aria-label={translate(expanded ? 'sidebar.collapseTopics' : 'sidebar.expandTopics')}
        onClick={() => setExpanded(open => !open)}>
        <ChevronRight aria-hidden size={16} className={expanded ? 'rotate-90' : undefined} />
      </IconButton>
    </div>
    <div id={topicsId} className="gg-topic-subrows" hidden={!expanded}>{expanded && children}</div>
  </>
}

/** The rows of a pick as `pickSections` made them; each shell draws its own row (`data-pick-row`, `role="option"`). */
export function PickList<T extends PickItem>({ sections, row, onMore }: {
  sections: readonly PickedSection<T>[]
  row: (item: T, topic: boolean) => ReactNode
  /** 「还有更多」 pressed: the section, or the group whose topics it is. */
  onMore: (id: string) => void
}) {
  const { t } = useTranslation('messaging')
  const { translate } = useSessionMessages()
  return sections.map((section) => (
    <div key={section.id} data-pick-section={section.id}>
      {section.title && <SectionLabel>{section.title}</SectionLabel>}
      {section.rows.map(({ item, topics, more }) => <Fragment key={item.id}>
        {topics.length ? <TopicGroup id={item.id} row={row(item, false)}>
          {topics.map((topic) => <Fragment key={topic.id}>{row(topic, true)}</Fragment>)}
          {more > 0 && <Button variant="ghost" size="sm" data-pick-more-topics={item.id} aria-expanded={false} style={{ ...MORE_STYLE, paddingLeft: 40 }}
            onClick={() => onMore(item.id)}>{t('chatList.moreTopics', { count: more })}</Button>}
        </TopicGroup> : row(item, false)}
      </Fragment>)}
      {section.more > 0 && <Button variant="ghost" size="sm" data-pick-more={section.id} aria-expanded={false} style={MORE_STYLE}
        onClick={() => onMore(section.id)}>{translate('palette.more', { count: section.more })}</Button>}
    </div>
  ))
}

/** Up, Down and Enter from the search field, over the rows as drawn: `active` is the row they are on, the first one while `first`. */
export function usePickKeys(sections: readonly PickedSection<PickItem>[], first: boolean) {
  const [list, setList] = useState<HTMLElement | null>(null)
  const [at, setAt] = useState<string | null>(null)
  const ids = sections.flatMap((section) => section.rows.flatMap(({ item, topics }) => [item.id, ...topics.map((topic) => topic.id)]))
  const active = at !== null && ids.includes(at) ? at : first ? ids[0] : undefined
  useRevealSelected(list, active)
  const onKeyDown = (event: KeyboardEvent) => {
    if (!list || isImeComposing(event) || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
    const rows = [...list.querySelectorAll<HTMLElement>('[data-pick-row]')]
    const index = rows.findIndex((row) => row.dataset.pickRow === active)
    event.preventDefault()
    if (event.key === 'Enter') rows[index]?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: event.metaKey, ctrlKey: event.ctrlKey }))
    else setAt(rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.dataset.pickRow ?? null)
  }
  return { active, setActive: setAt, setList, onKeyDown }
}
