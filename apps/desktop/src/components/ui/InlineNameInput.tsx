import { useState } from 'react'
import { i18n } from '@/i18n/runtime'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { readMobileShell } from '@/hooks/useMobileShell'
import { isImeComposing } from '@/lib/ime'

/**
 * The shared edit phase of a name: the name's own text turns editable where it stands, in its host's type (a host that
 * sets the type on the label itself passes it in className). Enter or leaving the field saves, Escape cancels.
 */
export function InlineNameInput({ name, onCommit, onClose, onFailed, label, placeholder, maxLength, testId, className = 'w-full' }: {
  name: string
  onCommit: (next: string) => Promise<void>
  onClose: () => void
  /** For a host with a line to say why a save failed ('' = a new attempt); the name turns red either way. */
  onFailed?: (message: string) => void
  label?: string
  placeholder?: string
  maxLength?: number
  testId?: string
  className?: string
}) {
  const [draft, setDraft] = useState(name)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const fail = (message: string) => { setFailed(message); onFailed?.(message) }
  const commit = async () => {
    if (busy) return
    const next = draft.trim()
    if (!next || next === name) { onClose(); return }
    setBusy(true)
    fail('')
    try {
      await onCommit(next)
      onClose()
    } catch (error) {
      rendererLogger('actions/InlineNameInput').error({ error }, 'action failed')
      fail(messageForUser(error, { fallback: i18n.t('errors.renameFailed', { ns: 'common' }) }))
    } finally {
      setBusy(false)
    }
  }
  return <input
    autoFocus
    className={className}
    data-testid={testId}
    aria-label={label}
    maxLength={maxLength}
    readOnly={busy}
    value={draft}
    onChange={(event) => setDraft(event.target.value)}
    onFocus={(event) => event.currentTarget.select()}
    onKeyDown={(event) => {
      // Escape ends the edit (or the input method's composition), never the sheet or card around it.
      if (event.key === 'Escape') event.stopPropagation()
      if (isImeComposing(event)) return
      if (event.key === 'Enter') {
        const phone = readMobileShell()
        event.preventDefault()
        if (phone) event.currentTarget.blur() // onBlur owns this save, including a failed attempt.
        else void commit()
      }
      else if (event.key === 'Escape') { event.preventDefault(); onClose() }
    }}
    onBlur={() => void commit()}
    placeholder={placeholder}
    aria-invalid={!!failed || undefined}
    data-rename-failed={failed ? 'true' : undefined}
    title={failed || undefined}
    style={{
      border: 'none', background: 'transparent', outline: 'none', padding: 0,
      color: failed ? 'var(--danger)' : 'inherit',
    }}
  />
}
