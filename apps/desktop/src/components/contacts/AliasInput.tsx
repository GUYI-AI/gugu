import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { isImeComposing } from '@/lib/ime'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'

type Owned = 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'disabled' | 'maxLength' | 'placeholder'

/**
 * The private alias field (#5645, WeChat-style) for a person, an agent or a group: type straight into it,
 * Enter or blur saves, Esc restores, 80 characters (the database limit), empty clears it. A failed save stays in the
 * box, marked invalid with the reason as its title, like a failed rename (InlineNameInput); typing again clears the mark.
 * A newer value from elsewhere replaces the text only while it differs from the saved one (an unsaved edit); text
 * typed back to the saved value counts as no edit.
 */
export function AliasInput({ alias, onSave, ...input }: {
  alias: string | null | undefined
  onSave: (alias: string) => Promise<void> | void
} & Omit<InputHTMLAttributes<HTMLInputElement>, Owned>) {
  const { t } = useTranslation('contacts')
  const saved = alias?.trim() ?? ''
  const [draft, setDraft] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState('')
  const edited = useRef(false)

  useEffect(() => { if (!edited.current) { setDraft(saved); setFailed('') } }, [saved])

  const save = async () => {
    const next = draft.trim()
    if (next === saved) edited.current = false
    if (next === saved || saving) return
    setSaving(true)
    setFailed('')
    try {
      await onSave(next)
      edited.current = false
    } catch (error) {
      rendererLogger('actions/AliasInput').error({ error }, 'alias save failed')
      setFailed(messageForUser(error))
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
      onChange={(event) => { edited.current = event.target.value.trim() !== saved; setDraft(event.target.value); setFailed('') }}
      onBlur={() => void save()}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); edited.current = false; setDraft(saved); setFailed('') }
      }}
    />
  )
}
