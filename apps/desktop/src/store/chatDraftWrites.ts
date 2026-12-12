import type { PromptEditorRef } from '@gugu/session-ui/react/components'

type DraftWrite = string | { at: 'start' | 'end'; text: string } | { clearIf: string; from?: { editor?: PromptEditorRef | null; read: () => string } }
type DraftEditor = () => PromptEditorRef | null
type DraftStore = { drafts: Record<string, string>; setDraft: (chatId: string, update: (text: string) => string) => void }

export function appendToDraft(draft: string, text: string): string {
  return draft.trim() ? `${draft}\n${text}` : text
}

/** Programmatic writes target the live document; the store is persistence for closed composers. */
export function createDraftWriter(store: () => DraftStore) {
  const editors = new Map<string | null, Set<DraftEditor>>()
  return {
    registerDraftEditor(chatId: string | null, resolve: DraftEditor) {
      const mounted = editors.get(chatId) ?? new Set<DraftEditor>()
      const text = [...mounted].at(-1)?.()?.getText() ?? (chatId ? store().drafts[chatId] ?? '' : '')
      mounted.add(resolve)
      editors.set(chatId, mounted)
      resolve()?.setText(text)
      return () => { mounted.delete(resolve); if (!mounted.size) editors.delete(chatId) }
    },
    writeDraft(chatId: string | null | undefined, write: DraftWrite) {
      const mounted = [...editors.get(chatId ?? null) ?? []].map((resolve) => resolve()).filter((editor) => editor !== null)
      // A durable send settles the shared slot, including a composer opened while it was pending.
      // Read the current document of this slot, not the editor instance that began the send.
      if (typeof write !== 'string' && 'clearIf' in write) {
        const consume = (text: string, editor?: PromptEditorRef) => {
          const trimmed = write.from ? text.trim() : text
          if (trimmed === write.clearIf) return ''
          // A shared prefix in another panel is not typing after Send. When closed, compare the sender's last live text.
          const own = editor ? editor === write.from?.editor : text === write.from?.read()
          return own && write.clearIf && trimmed.startsWith(write.clearIf)
            ? trimmed.slice(write.clearIf.length).trim() : text
        }
        if (mounted.length) {
          const current = mounted.at(-1)!.getText()
          // Only session commits require the current document to match exactly.
          // An empty sibling must not veto clearing the group editor that sent.
          if (!write.from && current !== write.clearIf) return
          const next = consume(current, mounted.at(-1))
          for (const editor of mounted) {
            const text = editor.getText(), remaining = consume(text, editor)
            if (text !== remaining) editor.setText(remaining)
          }
          if (chatId) store().setDraft(chatId, () => next)
        } else if (chatId) store().setDraft(chatId, consume)
        return
      }
      if (mounted.length) {
        for (const editor of mounted) {
          if (typeof write === 'string') editor.setText(write)
          else if (write.text) {
            const current = editor.getText()
            if (!current.trim()) editor.setText(write.text)
            else editor.insertText(write.text, write.at)
          }
        }
      } else if (chatId) {
        store().setDraft(chatId, (current) => typeof write === 'string' ? write : !write.text ? current
          : write.at === 'end' ? appendToDraft(current, write.text) : current.trim() ? `${write.text}\n${current}` : write.text)
      }
    },
  }
}
