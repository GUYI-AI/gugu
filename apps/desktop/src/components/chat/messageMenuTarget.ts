import { currentInteractionPolicy, type InteractionPolicy, type MessageOperation } from '@/lib/interactionPolicy'
import { isDom } from '@shared/dom-realm'
import type { MessageMenuAbout } from './messageActionItems'

/**
 * @@@menu-target — what a message's menu is about, one answer for every message surface (a chat's bubble, a task's
 * message card, right-click and long press alike), as Chrome, Finder and VS Code answer it: a link pressed is the link
 * (its own rows only), the words a person picked are the words (copy, quote, comment), a file pressed is that file, and
 * anything else is the message. `messageActionItems` gives each its rows.
 */
export type MessageMenuTarget =
  | { kind: 'selection'; text: string; at: Range | null }
  | { kind: 'link'; link: HTMLAnchorElement }
  | { kind: 'file'; file: string }
  | { kind: 'message' }

/** The words picked in a message: undefined when none; null when the selection runs out of it (the system keeps it). */
function selectedMessageText(root: HTMLElement, selection: Selection | null): string | null | undefined {
  if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) return undefined
  const start = root.contains(selection.anchorNode), end = root.contains(selection.focusNode)
  if (start && end) return selection.toString()
  return start || end || selection.getRangeAt(0).intersectsNode(root) ? null : undefined
}

export type PressedSelection = { text: string | null | undefined; at: Range | null }

/**
 * The selection as the press began. macOS selects the word under a right press before the menu event: that word is the
 * press's, not the person's, so only what was selected before it counts.
 */
export function pressedSelection(root: HTMLElement): PressedSelection {
  const selection = root.ownerDocument.getSelection()
  return { text: selectedMessageText(root, selection), at: selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null }
}

/**
 * What the press at `pressed` is about, given the selection before it. null: a selection that runs out of the message
 * (the system's menu keeps it). Right-clicking inside one's own selection is about the selection; then a link, then a
 * file (where the surface has file rows), then any other selection in the message, else the message.
 */
export function messageMenuTarget(pressed: EventTarget | null, before: PressedSelection, files = true): MessageMenuTarget | null {
  if (before.text === null) return null
  const element = isDom(pressed, 'Element') ? pressed : null
  const picked = before.text ? { kind: 'selection' as const, text: before.text, at: before.at } : null
  if (picked && (!element || !before.at || before.at.intersectsNode(element))) return picked
  const link = element?.closest<HTMLAnchorElement>('a[href]')
  if (link) return { kind: 'link', link }
  const file = files ? element?.closest<HTMLElement>('[data-message-file], [data-message-words]')?.dataset.messageFile : undefined
  if (file) return { kind: 'file', file }
  return picked ?? { kind: 'message' }
}

/** A menu not about the words drops the word the system selected under the press, so nothing looks picked that is not. */
export function dropPressSelection(root: HTMLElement, target: MessageMenuTarget): void {
  const selection = root.ownerDocument.getSelection()
  if (target.kind !== 'selection' && selection?.rangeCount && root.contains(selection.anchorNode)) selection.removeAllRanges()
}

/**
 * Which rows a target's menu draws. A file's are what its bytes allow (`messageFileActions`), the message's when they are
 * gone. Words that are only copied (a phone's: its own selection has its own bar) keep the message's menu.
 */
export function menuAbout(target: MessageMenuTarget, fileAbout: MessageMenuAbout | undefined, copyOnly: boolean): MessageMenuAbout {
  if (target.kind === 'file') return fileAbout ?? 'message'
  return copyOnly && target.kind === 'selection' ? 'message' : target.kind
}

type MenuMessage = Parameters<InteractionPolicy['messageActions']>[0] & { is_mine?: boolean; seq: number; retracted_at?: unknown }

/** Close the right click or long press menu before starting the selected action. */
export function policyActions(message: MenuMessage, account: string | undefined, whole: boolean, close: () => void) {
  const policy = currentInteractionPolicy()
  if (!policy || account !== policy.accountId || !whole || !message.is_mine || message.seq <= 0 || message.retracted_at) return {}
  const actions = policy.messageActions(message)
  const item = (op?: MessageOperation) => op && { label: op.label, run: () => {
    close()
    if (policy === currentInteractionPolicy()) op.run()
  } }
  return { change: item(actions.change), recall: item(actions.recall) }
}
