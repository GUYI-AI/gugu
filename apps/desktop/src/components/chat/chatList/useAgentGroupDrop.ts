import { useEffect, useRef, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { groupRoster } from '@/hooks/useRoomCollab'
import { myAgentJoinRequests } from '@/lib/agentJoinRequests'
import { chatService } from '@/lib/chat'
import { groupJoinError } from '@/lib/groupAgentJoinService'
import { confirmInvite } from '@/lib/groups/inviteConfirm'
import { notify } from '@/lib/notices'
import { UI_EVENTS } from '@/lib/uiEvents'

const TYPE = 'application/x-gugu-sidebar-agent'
type Agent = { id: string; name: string }
const closest = (event: DragEvent, selector: string) => (event.target as HTMLElement).closest<HTMLElement>(selector)

/** Only the avatar follows the pointer. The actual row stays mounted, with its unread marks and status. */
function followAgent(event: DragEvent, row: HTMLElement) {
  const doc = row.ownerDocument
  const leading = row.querySelector<HTMLElement>('.gg-list-row-leading')
  const preview = doc.createElement('div')
  preview.className = 'gg-agent-drag-preview'
  preview.setAttribute('aria-hidden', 'true')
  if (leading) {
    const face = leading.cloneNode(true) as HTMLElement
    face.querySelectorAll('.gg-avatar-unread-mark, .av-status').forEach(mark => mark.remove())
    face.style.transform = `scale(${28 / (leading.offsetWidth || 28)})`
    preview.append(face)
  } else preview.textContent = row.dataset.dragName?.slice(0, 1) ?? ''
  const blank = doc.createElement('canvas')
  blank.width = blank.height = 1
  event.dataTransfer.setDragImage(blank, 0, 0)
  const move = ({ clientX, clientY }: MouseEvent) => {
    // Place the badge above the pointer so the destination's second line stays legible.
    const x = clientX + 48 > doc.documentElement.clientWidth ? clientX - 44 : clientX + 12
    const y = clientY >= 44 ? clientY - 42 : clientY + 12
    preview.style.transform = `translate(${x}px, ${y}px)`
    preview.hidden = false
  }
  const leave = (e: globalThis.DragEvent) => { if (!e.relatedTarget) preview.hidden = true }
  move(event.nativeEvent)
  doc.body.append(preview)
  doc.addEventListener('dragover', move, true)
  doc.addEventListener('dragleave', leave, true)
  return () => {
    doc.removeEventListener('dragover', move, true)
    doc.removeEventListener('dragleave', leave, true)
    preview.remove()
  }
}

/** The drag belongs to this list. Never take an identity from an external drop or change the conversation on hover. */
export function useAgentGroupDrop(mine: ReadonlySet<string>) {
  const { t } = useTranslation('messaging')
  const source = useRef<Agent | null>(null)
  const over = useRef<HTMLElement | null>(null)
  const busy = useRef(false)
  const stopPreview = useRef<(() => void) | null>(null)
  const highlight = (row: HTMLElement | null) => {
    if (row === over.current) return
    over.current?.removeAttribute('data-agent-drop')
    over.current?.querySelector('[data-invite-preview]')?.removeAttribute('data-invite-preview')
    over.current = row
    if (!row || !source.current) return
    row.setAttribute('data-agent-drop', '')
    row.querySelector('.gg-list-row-subtitle')?.parentElement?.setAttribute('data-invite-preview',
      t('group.inviteConfirm.release', { agent: source.current.name }))
  }
  const clear = () => {
    stopPreview.current?.()
    stopPreview.current = null
    source.current = null
    highlight(null)
  }
  useEffect(() => () => { stopPreview.current?.() }, [])
  const target = (event: DragEvent) => source.current && mine.has(source.current.id) && event.dataTransfer.types.includes(TYPE)
    ? closest(event, '[data-chat-kind="group"][data-chat-id]') : null

  const invite = async (chatId: string, group: string, { id, name: agent }: Agent) => {
    busy.current = true
    try {
      const already = () => notify({ title: t('group.inviteConfirm.already', { agent }), tier: 'info' })
      const pending = () => notify({ title: t('group.picker.pendingApproval', { count: 1 }), tier: 'info' })
      if (groupRoster.peekValue(chatId, 'group')?.agents.some(member => member.id === id)) return already()
      if (myAgentJoinRequests.peekValue(chatId)?.get(id) === 'pending') return pending()
      const go = await confirmInvite(chatId, [id], 'add', agent)
      if (!go) return
      const { status } = await chatService.inviteGroupMember(chatId, id, go.confirmed)
      if (status === 'pending_approval') {
        void myAgentJoinRequests.refresh(chatId)
        return pending()
      }
      if (status === 'pending') return notify({ title: t('group.picker.invitationSent', { count: 1 }), tier: 'info' })
      if (status === 'rejected') return notify({ title: t('group.inviteConfirm.declined'), tier: 'error' })
      void groupRoster.refresh(chatId)
      window.dispatchEvent(new CustomEvent(UI_EVENTS.groupCollabChanged, { detail: { chatId } }))
      if (status === 'already_member') return already()
      notify({ title: t('group.inviteConfirm.joined', { agent, group }), tier: 'success' })
    } catch (error) {
      notify({ title: groupJoinError(error as Error).message, tier: 'error' })
    } finally {
      busy.current = false
    }
  }

  return {
    onDragStart(event: DragEvent) {
      clear()
      const row = closest(event, '[data-drag-agent]')
      const id = row?.dataset.dragAgent, name = row?.dataset.dragName
      if (!row || !id || !name || !mine.has(id)) return
      if (busy.current) { event.preventDefault(); return }
      source.current = { id, name }
      event.dataTransfer.clearData()
      event.dataTransfer.setData(TYPE, 'agent')
      event.dataTransfer.effectAllowed = 'copy'
      stopPreview.current = followAgent(event, row)
    },
    onDragOver(event: DragEvent) {
      const row = target(event)
      highlight(row)
      if (!row) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave(event: DragEvent) {
      if (!over.current?.contains(event.relatedTarget as Node | null)) highlight(null)
    },
    onDragEnd: clear,
    onDrop(event: DragEvent) {
      const row = target(event)
      const agent = source.current
      clear()
      if (!row?.dataset.chatId || !agent || busy.current) return
      event.preventDefault()
      event.stopPropagation()
      void invite(row.dataset.chatId, row.dataset.dropGroup ?? '', agent)
    },
  }
}
