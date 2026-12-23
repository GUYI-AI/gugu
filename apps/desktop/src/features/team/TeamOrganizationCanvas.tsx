import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { ContextMenu, DropdownMenu } from '@/components/ui/Menu'
import { ChevronLeft, Minus, MoreHorizontal, Plus, Users } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { refreshTag } from '@/lib/replica'
import { CARD, departmentSubtree, isBranch, placeCards, type BranchCard, type OrganizationCard, type Placement } from '../../session/shared/team/organizationTree'
import type { TeamMember } from '../../session/shared/team/types'
import { canChangeTopLevel, canManageCard, useDepartmentAssignment, useDepartmentChange } from './organizationCommand'
import { TEAM } from './replicas'
import { commandMember, seatTarget } from './seatLookup'
import { DepartmentDeleteDialog, DepartmentLeaderPicker, DepartmentMenuItems, type DepartmentAction } from './TeamDepartmentCommands'
import { TeamMemberCommandDialog, TeamMemberMenu, type TeamMemberCommand } from './TeamMembers'
import { BranchName, BranchSize, OrganizationLegend, PersonAgents, PersonName, useBranchName, useBranchSize, type OrganizationViewProps } from './TeamOrganizationCards'
import { AgentStatusBar } from './TeamRosterParts'

type StageHandle = { /** Once that card is placed. */ center: (key: string) => void; revealColumn: (key: string) => void; at: (point: { clientX: number; clientY: number }) => { x: number; y: number } }
const placed = (x: number, y: number, then = '') => ({ transform: `translate(${x}px, ${y}px) ${then}` })
const ZOOM = { min: .35, max: 1.6, readable: .85 }, DRAWER = 436
const INSET = { left: 38, right: 24, top: 68, bottom: 70 }

// Reserve the search and legend bands. A wide remainder label can extend past a normal card.
function revealColumn(box: HTMLDivElement, width: number, placement: Placement, column: OrganizationCard[], old: { x: number; y: number; z: number }) {
  const first = placement.get(column[0].key)!, last = placement.get(column[column.length - 1].key)!
  const more = column.find(card => card.kind === 'more')
  const w = more ? box.querySelector<HTMLElement>(`[data-card="${CSS.escape(more.key)}"]`)!.offsetWidth : CARD.width
  const height = box.clientHeight, h = last.y + CARD.height - first.y
  const whole = Math.max(...Array.from(placement.values(), p => p.y)) + CARD.height
  const fitAll = (height - INSET.right * 2) / whole
  const z = Math.max(ZOOM.min, Math.min(old.z, Math.max(ZOOM.readable, fitAll),
    (height - INSET.top - INSET.bottom) / h, (width - INSET.right * 2) / w))
  const full = z <= fitAll
  const origin = first.x === CARD.column ? INSET.left : old.x
  const search = box.querySelector<HTMLElement>('.gg-team-organization-search')!
  const preferred = full && first.x > CARD.column && (height - whole * z) / 2 < INSET.top
    ? Math.max(origin, search.offsetLeft + search.offsetWidth + 12 - CARD.column * z) : origin
  const x = Math.max(INSET.right - first.x * z, Math.min(preferred, width - INSET.right - (first.x + w) * z))
  const y = Math.max(INSET.top - first.y * z, Math.min(full ? (height - whole * z) / 2 : old.y, height - INSET.bottom - (last.y + CARD.height) * z))
  return { x, y, z }
}

/** Pans by dragging the background, zooms by wheel around the pointer. Its own state, so moving the view redraws no card. */
function CanvasStage({ placement, cards, drawerOpen, ref, overlay, children }: {
  placement: Placement; cards: OrganizationCard[]; drawerOpen: boolean; ref: Ref<StageHandle>; overlay: ReactNode; children: ReactNode
}) {
  const { t } = useTranslation('team'), stage = useRef<HTMLDivElement>(null), waiting = useRef<string | null>(null)
  const expanding = useRef<string | null>(null)
  // Mount the world at its measured transform. A painted origin would animate the first fit as if it were a pan.
  const [measured, setMeasured] = useState(false)
  const [view, setView] = useState({ x: 0, y: 0, z: 1 }), [moving, setMoving] = useState(false)
  const zoom = (factor: number, x: number, y: number) => setView(old => {
    const z = Math.min(ZOOM.max, Math.max(ZOOM.min, old.z * factor))
    return { z, x: x - (x - old.x) * z / old.z, y: y - (y - old.y) * z / old.z }
  })
  function fit() {
    const box = stage.current!, places = [...placement.values()], width = box.clientWidth - (drawerOpen ? DRAWER : 0)
    const height = box.clientHeight - INSET.top - INSET.bottom
    const w = Math.max(...places.map(p => p.x)) + CARD.width, h = Math.max(...places.map(p => p.y)) + CARD.height
    const z = Math.max(ZOOM.readable, Math.min(1, (width - INSET.left - INSET.right) / w, height / h))
    const rootCenter = placement.get('root')!.y + CARD.height / 2
    setView({ z, x: INSET.left, y: INSET.top + height / 2 - (h * z <= height ? h / 2 : rootCenter) * z })
  }
  function center() {
    const place = waiting.current === null ? undefined : placement.get(waiting.current), box = stage.current
    if (!place || !box) return
    waiting.current = null
    const width = box.clientWidth - (drawerOpen ? DRAWER : 0)
    setView(old => ({ ...old, x: width / 2 - (place.x + CARD.width / 2) * old.z, y: box.clientHeight / 2 - (place.y + CARD.height / 2) * old.z }))
  }
  useImperativeHandle(ref, () => ({
    center: key => { expanding.current = null; waiting.current = key; center() },
    revealColumn: key => { expanding.current = key },
    at: point => { const box = stage.current!.getBoundingClientRect(); return { x: (point.clientX - box.left - view.x) / view.z, y: (point.clientY - box.top - view.y) / view.z } },
  }))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the first layout alone decides the first view; later ones keep the reader's
  useLayoutEffect(() => { fit(); setMeasured(true) }, [])
  // A card asked for before it was placed is centered by the layout that places it.
  useLayoutEffect(center, [placement, drawerOpen])
  useLayoutEffect(() => {
    if (!expanding.current) return
    const column = cards.filter(card => card.parent === expanding.current)
    if (column.some(card => card.kind === 'pending')) return
    expanding.current = null
    if (!column.length) return
    const box = stage.current!, width = box.clientWidth - (drawerOpen ? DRAWER : 0)
    setView(revealColumn(box, width, placement, column, view))
  }, [cards, placement, drawerOpen, view])
  useEffect(() => {
    const box = stage.current!
    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('.gg-team-organization-search')) return
      event.preventDefault()
      const at = box.getBoundingClientRect()
      zoom(Math.exp(-event.deltaY * .0015), event.clientX - at.left, event.clientY - at.top)
    }
    box.addEventListener('wheel', wheel, { passive: false })
    return () => box.removeEventListener('wheel', wheel)
  }, [])
  const step = (factor: number) => zoom(factor, stage.current!.clientWidth / 2, stage.current!.clientHeight / 2)
  return <div ref={stage} className="gg-team-canvas" data-moving={moving || undefined} data-drawer={drawerOpen || undefined}
    onPointerDown={event => {
      if (event.button !== 0 || event.target !== event.currentTarget) return
      event.currentTarget.setPointerCapture(event.pointerId); setMoving(true)
    }}
    onPointerMove={event => { if (moving) setView(old => ({ ...old, x: old.x + event.movementX, y: old.y + event.movementY })) }}
    onPointerUp={() => setMoving(false)} onPointerCancel={() => setMoving(false)}>
    {measured && <div className="gg-team-canvas-world" data-moving={moving || undefined} style={placed(view.x, view.y, `scale(${view.z})`)}>{children}</div>}
    {overlay}
    <OrganizationLegend />
    <div className="gg-team-canvas-zoom">
      <IconButton size="sm" aria-label={t('zoomOut')} onClick={() => step(1 / 1.2)}><Minus /></IconButton>
      <Button size="sm" variant="ghost" aria-label={t('zoomFit')} onClick={fit}>{Math.round(view.z * 100)}%</Button>
      <IconButton size="sm" aria-label={t('zoomIn')} onClick={() => step(1.2)}><Plus /></IconButton>
    </div>
  </div>
}

/** On the card itself: not its buttons, and not a menu it opened, whose clicks React also sends up to the card. */
const onCardItself = (event: React.SyntheticEvent<HTMLElement>) => {
  const target = event.target as HTMLElement
  return event.currentTarget.contains(target) && !target.closest('button,input')
}

type Drag = { key: string; over: string | null; x: number; y: number }
/** Dragging a person moves that one placement; dragging a department moves everything under it. */
function useCardDrag({ context, tree, organization }: OrganizationViewProps, stage: React.RefObject<StageHandle | null>) {
  const { t } = useTranslation('team'), name = useBranchName()
  const assignment = useDepartmentAssignment({ context, revision: tree.organization_revision }), change = useDepartmentChange({ context, tree })
  const [drag, setDrag] = useState<Drag | null>(null), dragged = useRef(false)
  function accepts(card: OrganizationCard, over: BranchCard) {
    if (card.kind === 'person') {
      return over.kind === 'department' ? !card.seat.unit_ids.includes(over.key) : over.kind === 'unassigned' && card.unitId !== null
    }
    return card.kind === 'department' && over.key !== card.parent
      && (over.kind === 'department' ? !departmentSubtree(tree.nodes, card.key).has(over.key) : over.kind === 'root' && canChangeTopLevel(context, tree))
  }
  function drop(card: OrganizationCard, over: BranchCard) {
    if (over.department) organization.reveal(over.department.id)
    if (card.kind === 'department') { void change.move(card.department!, over.department?.id ?? null); return }
    if (card.kind !== 'person') return
    const person = card.seat.name, member_ids = [card.seat.id]
    if (over.department) {
      void assignment.assign({ action: 'move', unit_id: over.department.id, ...(card.unitId ? { from_unit_id: card.unitId } : {}), member_ids },
        t('departmentMoved', { person, department: name(over) }))
    } else {
      const department = tree.nodes.find(node => node.id === card.unitId)!.name
      void assignment.assign({ action: 'remove', unit_id: card.unitId, member_ids },
        t(card.seat.unit_ids.length === 1 ? 'departmentLeftLast' : 'departmentLeft', { person, department }))
    }
  }
  const draggable = (card: OrganizationCard) => context.role !== 'member' && (card.kind === 'person' || card.kind === 'department')
  const handlers = (card: OrganizationCard): ComponentProps<'div'> => draggable(card) ? {
    onPointerDown: event => {
      dragged.current = false
      if (event.button !== 0 || !onCardItself(event)) return
      const start = { x: event.clientX, y: event.clientY }, pointer = event.pointerId
      let over: BranchCard | null = null
      const move = (next: PointerEvent) => {
        if (next.pointerId !== pointer || !dragged.current && Math.hypot(next.clientX - start.x, next.clientY - start.y) < 6) return
        dragged.current = true
        const key = document.elementsFromPoint(next.clientX, next.clientY).map(element => element.closest<HTMLElement>('[data-card]')?.dataset.card).find(Boolean)
        const target = organization.cards.find(item => item.key === key)
        over = target && isBranch(target) && accepts(card, target) ? target : null
        setDrag({ key: card.key, over: over?.key ?? null, ...stage.current!.at(next) })
      }
      const end = (next: PointerEvent) => {
        if (next.pointerId !== pointer) return
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end)
        setDrag(null)
        if (next.type === 'pointerup' && over) drop(card, over)
      }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
    },
    // The click that ends a drag is not a click on the card.
    onClickCapture: event => { if (dragged.current) { event.stopPropagation(); dragged.current = false } },
  } : {}
  return { drag, handlers, error: assignment.error || change.error }
}

function CardFace({ card }: { card: OrganizationCard }) {
  const { t, i18n } = useTranslation('team'), size = useBranchSize()
  if (isBranch(card)) return <><BranchName card={card} /><BranchSize card={card} /><AgentStatusBar counts={card.counts.agents} />
    {card.children !== 0 && <span className="gg-team-card-toggle" aria-hidden="true">{card.open ? <ChevronLeft size={13} />
      : new Intl.NumberFormat(i18n.resolvedLanguage).format(card.children)}</span>}</>
  if (card.kind === 'person') return <><Avatar name={card.seat.name} avatarUrl={card.seat.avatar} seed={card.seat.identity_id} isAgent={false} size="sm" />
    <div><PersonName seat={card.seat} /><PersonAgents agents={card.agents} /></div></>
  if (card.kind === 'more') return <><span className="gg-team-mail-icon"><Users size={16} /></span>
    <div><strong>{t('organizationMore', { count: card.count })}</strong><span className="gg-team-branch-size">{t('organizationMoreHint', { agents: size.agents(card.agents) })}</span></div></>
  return <LoadingIndicator size="inline" ariaLabel={t('loading')} />
}

const treeItem = (card: OrganizationCard, selected: boolean) => ({
  role: 'treeitem', tabIndex: 0, 'data-card': card.key, 'data-kind': card.kind, 'data-selected': selected || undefined,
  'aria-level': card.depth + 1, 'aria-selected': selected, 'aria-expanded': isBranch(card) && card.children !== 0 ? card.open : undefined,
})

/** Enter or leaving the field keeps the name, Escape or an empty name drops it. A refused name stays to be corrected. */
function NameField({ initial, commit, cancel }: { initial: string; commit: (name: string) => Promise<boolean>; cancel: () => void }) {
  const { t } = useTranslation('team'), [name, setName] = useState(initial), settled = useRef(false), input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select() }, [])
  async function finish() {
    if (settled.current) return
    const value = name.trim().normalize()
    settled.current = true
    if (!value || value === initial) { cancel(); return }
    if (!await commit(value)) { settled.current = false; input.current?.focus({ preventScroll: true }) }
  }
  return <input ref={input} className="gg-team-card-name" aria-label={t('departmentName')} placeholder={t('departmentNew')} maxLength={80} value={name}
    onChange={event => setName(event.target.value)} onBlur={() => { void finish() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) void finish()
      if (event.key === 'Escape') { settled.current = true; cancel() }
    }} />
}

export function TeamOrganizationCanvas(props: OrganizationViewProps & { search: ReactNode; drawerOpen: boolean }) {
  const { context, tree, organization, openPerson, openMore, search, drawerOpen } = props
  const { t } = useTranslation('team'), { cards, selected, draftUnder } = organization, name = useBranchName()
  const stage = useRef<StageHandle>(null), world = useRef<HTMLDivElement>(null)
  const placement = useMemo(() => placeCards(cards), [cards])
  const change = useDepartmentChange({ context, tree }), { drag, handlers, error: dragError } = useCardDrag(props, stage)
  const [renaming, setRenaming] = useState<string | null>(null), [command, setCommand] = useState<{ key: string; action: 'leader' | 'delete' } | null>(null)
  const [memberCommand, setMemberCommand] = useState<{ member: TeamMember; action: TeamMemberCommand } | null>(null), [memberError, setMemberError] = useState('')
  const admin = context.role !== 'member', error = change.error || dragError || memberError
  useEffect(() => { if (selected) stage.current?.center(selected) }, [selected])

  // A menu leaves the focus where its command went as it closes: the name being typed, or the list of people.
  const returnFocus = () => !command && !world.current?.querySelector('input')
  function act(card: BranchCard, action: DepartmentAction) {
    change.setError('')
    if (action === 'create') { organization.reveal(card.department?.id ?? null); organization.setDraftUnder(card.key); stage.current?.center(`${card.key}/draft`) }
    else if (action === 'rename') setRenaming(card.key)
    else if (action !== 'move') setCommand({ key: card.key, action })
  }
  async function create(parent: string, value: string) {
    const made = await change.create(parent === 'root' ? null : parent, value)
    if (!made) return false
    organization.setDraftUnder(null); organization.setSelected(made.unit_id)
    return true
  }
  function choose(card: OrganizationCard) {
    if (isBranch(card)) {
      if (!card.open) stage.current?.revealColumn(card.key)
      organization.setSelected(card.key === selected ? selected : null)
      organization.toggle(card.key)
    }
    if (card.kind === 'person') { organization.setSelected(card.key); openPerson(seatTarget(card.seat)) }
    if (card.kind === 'more') openMore(card.unitId)
  }
  const hot = new Set<string>()
  for (let key = selected; key !== null;) { hot.add(key); key = cards.find(card => card.key === key)?.parent ?? null }
  const commanded = cards.find((card): card is BranchCard => card.key === command?.key && isBranch(card)), unit = commanded?.department
  const target = commanded && { context, tree, card: commanded }, closeCommand = () => setCommand(null)
  const wire = (card: OrganizationCard) => {
    const from = placement.get(card.parent!)!, to = placement.get(card.key)!, middle = CARD.height / 2, x = from.x + CARD.width, half = (x + to.x) / 2
    return `M${x} ${from.y + middle}C${half} ${from.y + middle} ${half} ${to.y + middle} ${to.x} ${to.y + middle}`
  }
  function card(item: OrganizationCard) {
    const place = placement.get(item.key)!, branch = isBranch(item) ? item : null
    const editing = item.kind === 'draft' || item.key === renaming
    const manage = branch && canManageCard({ context, tree, card: branch }) ? { context, tree, card: branch } : null
    const menu = manage && <DepartmentMenuItems target={manage} onAction={action => act(manage.card, action)}
      onMove={parent => { if (parent) organization.reveal(parent); void change.move(manage.card.department!, parent) }} />
    const body = <div className="gg-team-card" {...treeItem(item, item.key === selected)} aria-label={branch ? name(branch) : item.kind === 'person' ? item.seat.name : undefined}
      data-naming={editing || undefined} data-drop={item.key === drag?.over || undefined} data-dragging={item.key === drag?.key || undefined}
      style={placed(place.x, place.y)} {...handlers(item)}
      onClick={event => { if (onCardItself(event)) choose(item) }}
      onDoubleClick={event => { if (onCardItself(event) && manage && item.kind === 'department') setRenaming(item.key) }}
      onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); choose(item) } }}>
      {editing ? <NameField initial={branch?.name ?? ''} cancel={() => { setRenaming(null); organization.setDraftUnder(null) }}
        commit={async value => branch?.department ? await change.rename(branch.department, value) !== undefined && (setRenaming(null), true) : create(draftUnder!, value)} />
        : <CardFace card={item} />}
      {/* Stays while the card is being named: unmounting a closing menu takes the focus away from the name. */}
      {menu && <DropdownMenu.Root>
        <DropdownMenu.Trigger render={<IconButton size="sm" className="gg-team-card-menu" aria-label={t('departmentManage', { name: name(branch!) })}><MoreHorizontal /></IconButton>} />
        <DropdownMenu.Content align="start" className="gg-team-glass" finalFocus={returnFocus}>{menu}</DropdownMenu.Content>
      </DropdownMenu.Root>}
    </div>
    const person = item.kind === 'person' ? commandMember(item.seat, admin) : null
    return person ? <TeamMemberMenu key={item.key} member={person} row={body} onCommand={action => setMemberCommand({ member: person, action })}
      onChanged={() => refreshTag(TEAM)} onError={setMemberError} />
      : menu ? <ContextMenu.Root key={item.key}><ContextMenu.Trigger render={body} /><ContextMenu.Content className="gg-team-glass" finalFocus={returnFocus}>{menu}</ContextMenu.Content></ContextMenu.Root>
        : <div key={item.key} role="presentation">{body}</div>
  }
  const ghost = drag && cards.find(item => item.key === drag.key)
  return <CanvasStage ref={stage} cards={cards} placement={placement} drawerOpen={drawerOpen} overlay={<>{search}{error && <p role="alert" className="gg-team-error">{error}</p>}
    {target && unit && command?.action === 'leader' && <DepartmentLeaderPicker target={target} unit={unit} onClose={closeCommand}
      anchor={world.current?.querySelector(`[data-card="${CSS.escape(unit.id)}"]`) ?? undefined} />}
    {target && unit && command?.action === 'delete' && <DepartmentDeleteDialog target={target} unit={unit} onClose={closeCommand} />}
    {memberCommand && <TeamMemberCommandDialog {...memberCommand} onClose={() => setMemberCommand(null)} onChanged={() => refreshTag(TEAM)} />}</>}>
    <svg className="gg-team-canvas-wires" aria-hidden="true">{cards.filter(item => item.parent !== null).map(item =>
      <path key={item.key} d={wire(item)} data-hot={hot.has(item.key) || undefined} />)}</svg>
    <div ref={world} role="tree" aria-label={t('organizationChart')}>{cards.map(card)}</div>
    {drag && ghost && <div className="gg-team-card gg-team-card-ghost" data-kind={ghost.kind} aria-hidden="true"
      style={placed(drag.x - CARD.width / 2, drag.y - CARD.height / 2, 'rotate(-2deg)')}><CardFace card={ghost} /></div>}
  </CanvasStage>
}
