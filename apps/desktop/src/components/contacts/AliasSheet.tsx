import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '../Avatar'
import { Sheet } from '../ui/Sheet'
import { Button } from '../ui/Button'
import { messageForUser } from '../../lib/userFacingError'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { cn } from '@/lib/cn'
import { isImeComposing } from '@/lib/ime'

/** The text box of these small sheets. */
export const sheetInputClass = 'box-border w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-transparent px-3 text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--fg)] outline-none [font-family:inherit] placeholder:text-[var(--muted-fg)] focus:border-[var(--border-strong)]'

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

  const save = async () => {
    if (saving) return
    const next = draft.trim()
    if (next === saved || (!next && !allowEmpty)) { onClose(); return }
    setSaving(true)
    setError(null)
    try {
      await onSave(next)
      onClose()
    } catch (err) {
      setError(messageForUser(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet
      onClose={onClose}
      ariaLabel={title}
      testId={ids?.sheet}
      desktopWidth="min(400px, 100%)"
      mobileFitContent
    >
      <div className="flex flex-col gap-4 px-5 pb-4 pt-5">
        {heading ?? <h2 className="m-0 text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold text-[var(--fg)]">{title}</h2>}
        <input
          data-testid={ids?.input}
          className={cn(sheetInputClass, 'h-[var(--control-h-xl)] py-0 max-[719px]:h-[var(--control-h-touch)]')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isImeComposing(e)) void save() }}
          placeholder={placeholder}
          aria-label={label}
          maxLength={maxLength}
          autoFocus
          disabled={saving}
        />
        {error ? <div role="alert" className="text-sm text-[var(--danger-fg)]">{error}</div> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            data-testid={ids?.save}
            onClick={() => void save()}
            disabled={saving}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
