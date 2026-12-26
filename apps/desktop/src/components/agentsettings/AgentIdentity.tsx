import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { Image } from '@/lib/icons'
import { isImeComposing } from '@/lib/ime'
import { Avatar } from '../Avatar'

/**
 * The head of my agent's 详情: its picture and bio are each changed where they stand. Drawn in the session page as well
 * as the shell, so saving is the caller's (which says a failure); until it is done the page shows what was chosen.
 */

/** Press the picture to choose another one. */
export function AgentAvatarButton({ agentId, name, avatar, size, onPick }: {
  agentId: string; name: string; avatar: string | null; size: number; onPick: (file: File) => Promise<void>
}) {
  const { t } = useTranslation('agents')
  const input = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const change = async (file: File | undefined) => {
    if (!file || preview) return
    setPreview(URL.createObjectURL(file))
    try { await onPick(file) }
    finally { setPreview(null) }
  }
  return (
    <>
      <ButtonPrimitive type="button" title={t('details.changePicture')} aria-label={t('details.changePicture')}
        data-testid="agent-details-avatar" onClick={() => input.current?.click()} className="relative block cursor-pointer rounded-full">
        <Avatar name={name} avatarUrl={preview ?? avatar} seed={agentId} size={size} isAgent />
        <span aria-hidden className="absolute -end-1 -bottom-0.5 grid size-[22px] place-items-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--muted-fg)]"><Image size={14} /></span>
      </ButtonPrimitive>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="sr-only" tabIndex={-1}
        data-testid="agent-details-avatar-input"
        onChange={(event) => { void change(event.target.files?.[0]); event.target.value = '' }} />
    </>
  )
}

/**
 * Press the bio (or 添加简介) to write it in place: Enter or leaving saves, Escape keeps the old one. One that could not be
 * saved stays in its box, to be sent again or given up.
 */
export function AgentBio({ bio, onSave, className = '' }: { bio: string; onSave: (bio: string) => Promise<boolean>; className?: string }) {
  const { t } = useTranslation('agents')
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const ended = useRef(false)
  const shown = saving ?? bio
  const end = async (keep: boolean) => {
    if (ended.current || draft === null) return
    ended.current = true
    const next = draft.trim()
    setDraft(null)
    if (!keep || next === bio) return
    setSaving(next)
    try {
      if (!(await onSave(next))) { ended.current = false; setRefused(true); setDraft(next) }
    } finally { setSaving(null) }
  }
  const box = `w-full max-w-[300px] rounded-[var(--radius-control)] text-center text-[length:var(--font-caption)] leading-[var(--lh-body)] [overflow-wrap:anywhere] ${className}`
  if (draft === null) {
    return (
      <ButtonPrimitive type="button" data-testid="agent-details-bio" disabled={saving !== null}
        onClick={() => { ended.current = false; setRefused(false); setDraft(bio) }}
        className={`${box} block cursor-text px-2 py-[3px] enabled:hover:bg-row-hover ${shown ? 'text-[var(--muted-fg)]' : 'text-[var(--faint-fg)]'}`}>
        <span className="line-clamp-3 text-pretty">{shown || t('details.addBio')}</span>
      </ButtonPrimitive>
    )
  }
  return (
    // Coming back after a refused save it does not take the keyboard: the person may be elsewhere by now.
    <textarea autoFocus={!refused} rows={1} value={draft} placeholder={t('settings.profile.bioPlaceholder')} data-testid="agent-details-bio-input"
      aria-label={t('settings.profile.bio')} className={`${box} block max-h-[126px] resize-none border-0 bg-[var(--muted)] px-2 py-[3px] text-[var(--fg)] outline-none [field-sizing:content]`}
      onChange={(event) => setDraft(event.target.value)} onBlur={() => void end(true)}
      onFocus={(event) => event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length)}
      onKeyDown={(event) => {
        // Escape ends this edit (or the input method's composition), never the sheet around it.
        if (event.key === 'Escape') event.stopPropagation()
        if (isImeComposing(event)) return
        if (event.key === 'Escape') { event.preventDefault(); void end(false) }
        else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void end(true) }
      }} />
  )
}
