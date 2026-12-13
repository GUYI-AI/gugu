import { useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { isImeComposing } from '@/lib/ime'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'

type Owned = 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'disabled' | 'maxLength' | 'placeholder'

/**
 * The private alias field (#5645, WeChat-style) for a person, an agent or a group: type straight into it,
 * Enter or blur saves, Esc restores, 80 characters (the database limit), empty clears it. A failed save stays in the
 * box, outlined in the danger colour and marked invalid with the reason as its title; typing again clears the mark.
 * An external update replaces the text only when there is no unsaved edit. Typing back to the saved value counts as
 * no edit.
 */
export function AliasInput({ alias, onSave, ...input }: {
  alias: string | null | undefined
  onSave: (alias: string) => Promise<void> | void
} & Omit<InputHTMLAttributes<HTMLInputElement>, Owned>) {
  const { t } = useTranslation('contacts')
  const saved = alias?.trim() ?? ''
  const [draft, setDraft] = useState(saved)
  const [saving, setSaving] = useState(false)
  // A failed save is kept with the text it tried to save, and shown only while that text is still the unsaved draft:
  // a newer value from elsewhere may have replaced it before the failure arrived.
  const [failure, setFailure] = useState<{ text: string; message: string } | null>(null)
  const failed = failure && failure.text === draft.trim() && failure.text !== saved ? failure.message : ''
  // Whether the text is an unsaved edit is decided when a newer value arrives: the text follows it when it still
  // equals the value it was saved as (no edit) or already equals the newer one. A failure whose text has become the
  // saved value is retired. Layout effect: both land before paint, so no frame shows the old text with its old failure.
  const savedBefore = useRef(saved)
  useLayoutEffect(() => {
    const before = savedBefore.current
    savedBefore.current = saved
    setDraft((text) => (text.trim() === before || text.trim() === saved ? saved : text))
    setFailure((current) => (current?.text === saved ? null : current))
  }, [saved])

  const save = async () => {
    const next = draft.trim()
    if (next === saved || saving) return
    setSaving(true)
    setFailure(null)
    try {
      await onSave(next)
    } catch (error) {
      rendererLogger('actions/AliasInput').error({ error }, 'alias save failed')
      setFailure({ text: next, message: messageForUser(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <input
      {...input}
      value={draft}
      disabled={saving}
      maxLength={80}
      placeholder={t('profile.notSet')}
      aria-invalid={!!failed || undefined}
      title={failed || input.title}
      // The failure is visible on every host's look (some have no border): an outline drawn over the field's own style.
      style={failed ? { ...input.style, outline: '1px solid var(--danger)', outlineOffset: 0 } : input.style}
      onChange={(event) => { setDraft(event.target.value); setFailure(null) }}
      onBlur={() => void save()}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(saved); setFailure(null) }
      }}
    />
  )
}
