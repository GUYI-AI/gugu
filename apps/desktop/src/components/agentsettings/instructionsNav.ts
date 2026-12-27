import { useSyncExternalStore } from 'react'
import { showModal } from '@renderer/lib/modal/modal-provider'
import type { SaveResult } from '../../lib/agentInstructions'

/** Something that can be written: the agent's own instructions, or a file in its project. */
export type Doc = {
  read: () => { text: string; rev: string }
  /** Read it again from where it lives (after a conflict, to take the newer text). */
  reload: () => Promise<void>
  save: (text: string, from: string) => Promise<SaveResult>
}

type Editor = {
  /** Typed and not saved yet, being saved, or refused. */
  pending: () => boolean
  /** Sends what is left to send; true once all of it is saved. */
  settle: () => Promise<boolean>
}

/**
 * One open 指令 page: its editors, where its back goes, and what its head says. Two agents' pages can be open at once,
 * so none of this is shared between pages.
 */
export function createInstructionsNav() {
  const listeners = new Set<() => void>()
  const editors: { own: Editor | null; file: Editor | null } = { own: null, file: null }
  let heading: string | null = null
  let asking = false
  const holds = () => Boolean(editors.own?.pending() || editors.file?.pending())
  return {
    editors,
    holds,
    /** With a file open, Esc / back first returns to the instructions. */
    back: { current: null as (() => boolean) | null },
    /**
     * Asked before the text of these editors goes away (all of them, or one): what is typed is saved first, and text that
     * cannot be saved is dropped only if the owner says so. `true` at once when there is nothing to save.
     */
    mayLeave: (t: (key: string) => string, slot?: 'own' | 'file'): boolean | Promise<boolean> => {
      const open = (slot ? [editors[slot]] : [editors.own, editors.file]).filter((editor): editor is Editor => !!editor?.pending())
      if (open.length === 0) return true
      if (asking) return false
      asking = true
      return Promise.all(open.map((editor) => editor.settle())).then((saved) => saved.every(Boolean) || new Promise<boolean>((answer) => {
        showModal('confirmActionModal', { title: t('settings.instructions.discardTitle'), confirmLabel: t('settings.instructions.discard'),
          variant: 'destructive', onSuccess: () => answer(true), onClose: () => answer(false) })
      })).finally(() => { asking = false })
    },
    /** Phone: an open file is the next screen, and the top bar's title is its name (as T3's phone layout). */
    heading: () => heading,
    setHeading: (next: string | null) => { heading = next; listeners.forEach((fn) => fn()) },
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
  }
}
export type InstructionsNav = ReturnType<typeof createInstructionsNav>
/** Goes on once the page may be left: at once when it can be, never if the owner keeps the text. */
export const whenLeft = (may: boolean | Promise<boolean>, go: () => void) => {
  if (may === true) go()
  else if (may) void may.then((yes) => { if (yes) go() })
}
export const useInstructionsHeading = (nav: InstructionsNav) => useSyncExternalStore(nav.subscribe, nav.heading)
