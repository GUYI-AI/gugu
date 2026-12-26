import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '../Avatar'
import { AskSheet, AskText } from '../ui/Ask'
import { Field } from '../ui/Field'
import { Button } from '../ui/Button'
import { messageForUser } from '../../lib/userFacingError'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { isImeComposing } from '@/lib/ime'

// The private contact alias editor of the contact row menu, on every shell.
export function AliasSheet({ name, alias, avatarUrl, seed, onSave, onClose }: {
  name: string; alias?: string | null; avatarUrl?: string | null; seed: string
  onSave: (alias: string) => Promise<void>; onClose: () => void
}) {
  const { t } = useTranslation('contacts')
  return <NameEditSheet title={t('contextMenu.setAlias')} label={t('profile.alias')} placeholder={t('profile.notSet')}
    value={alias?.trim() ?? ''} onSave={onSave} onClose={onClose} allowEmpty maxLength={80} ids={aliasIds}
    heading={<PersonSheetHeading name={name} avatarUrl={avatarUrl} seed={seed} line={t('contextMenu.setAlias')} />} />
}

/** Whom a small sheet is about, and what it does to them. */
export function PersonSheetHeading({ name, avatarUrl, seed, isAgent, line }: { name: string; avatarUrl?: string | null; seed: string; isAgent?: boolean; line: string }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar name={name} avatarUrl={avatarUrl} seed={seed} isAgent={isAgent} size="md" />
      <div className="min-w-0">
        <div className="truncate text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold text-[var(--fg)]">{name}</div>
        <div className="text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--text-secondary)]">{line}</div>
      </div>
    </div>
  )
}

const aliasIds = {
  sheet: AUTOMATION_TEST_IDS.contactAliasSheet,
  input: AUTOMATION_TEST_IDS.contactAliasSheetInput,
  save: AUTOMATION_TEST_IDS.contactAliasSheetSave,
}

/** A save that has not answered by then has failed: the dialog cannot be closed while it saves. */
const SAVE_LIMIT_MS = 15_000

type NameEditIds = { sheet: string; input: string; save: string }

export function NameEditSheet({ title, label, placeholder, value, heading, maxLength, ids, allowEmpty = false, onSave, onClose }: {
  title: string; label: string; placeholder?: string; value: string; heading?: ReactNode; maxLength?: number; ids?: NameEditIds; allowEmpty?: boolean
  onSave: (name: string) => Promise<void>; onClose: () => void
}) {
  const { t } = useTranslation('contacts')
  const saved = value
  const [draft, setDraft] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // After a save that never answered, the other end may already hold the new name: the name the dialog opened
  // with no longer shows that there is nothing to save.
  const unanswered = useRef(false)

  const save = async () => {
    if (saving) return
    const next = draft.trim()
    if ((next === saved && !unanswered.current) || (!next && !allowEmpty)) { onClose(); return }
    setSaving(true)
    setError(null)
    let limit: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    try {
      await Promise.race([onSave(next), new Promise<never>((_, reject) => {
        limit = setTimeout(() => { timedOut = true; reject(new Error('save timed out')) }, SAVE_LIMIT_MS)
      })])
      onClose()
    } catch (err) {
      if (timedOut) unanswered.current = true
      setError(timedOut ? t('common.saveTimedOut') : messageForUser(err))
    } finally {
      clearTimeout(limit)
      setSaving(false)
    }
  }

  return (
    <AskSheet
      // While it saves it stays: a failure needs somewhere to be said.
      onClose={() => { if (!saving) onClose() }}
      ariaLabel={title}
      testId={ids?.sheet}
      title={heading ?? title}
      actions={<>
        <Button onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
        <Button variant="primary" data-testid={ids?.save} onClick={() => void save()} disabled={saving}>{t('common.save')}</Button>
      </>}
    >
      <Field.Root>
        <Field.Input
          data-testid={ids?.input}
          value={draft}
          onChange={(e: { target: { value: string } }) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isImeComposing(e)) void save() }}
          placeholder={placeholder}
          aria-label={label}
          maxLength={maxLength}
          autoFocus
          disabled={saving}
        />
      </Field.Root>
      {error ? <AskText tone="danger">{error}</AskText> : null}
    </AskSheet>
  )
}
