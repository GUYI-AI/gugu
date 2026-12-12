import { useEffect, useState, type InputHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { isImeComposing } from '@/lib/ime'

type Owned = 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'disabled' | 'maxLength' | 'placeholder'

/**
 * The private alias field (#5645, WeChat-style) for a person, an agent or a group: type straight into it,
 * Enter or blur saves, Esc restores, 80 characters (the database limit), empty clears it.
 */
export function AliasInput({ alias, onSave, ...input }: {
  alias: string | null | undefined
  onSave: (alias: string) => Promise<void> | void
} & Omit<InputHTMLAttributes<HTMLInputElement>, Owned>) {
  const { t } = useTranslation('contacts')
  const saved = alias?.trim() ?? ''
  const [draft, setDraft] = useState(saved)
  const [saving, setSaving] = useState(false)

  useEffect(() => { setDraft(saved) }, [saved])

  const save = async () => {
    const next = draft.trim()
    if (next === saved || saving) return
    setSaving(true)
    try { await onSave(next) } finally { setSaving(false) }
  }

  return (
    <input
      {...input}
      value={draft}
      disabled={saving}
      maxLength={80}
      placeholder={t('profile.notSet')}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') setDraft(saved)
      }}
    />
  )
}
