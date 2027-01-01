import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { bundledPicture } from '@/lib/agentAvatar'
import { agentFaceChoices, faceImageUrl, identityFace } from '@/lib/identityFace'
import { toast } from '@renderer/lib/hooks/use-toast'
import { AgentAvatarPicker } from './AgentAvatarPicker'
import { isImeComposing } from '@/lib/ime'
import { Avatar } from '../Avatar'

/**
 * The head of my agent's 详情: its picture and bio are each changed where they stand. Drawn in the session page as well
 * as the shell, so saving is the caller's (which says a failure); until it is done the page shows what was chosen.
 */

/** Press the picture to choose another one. */
export function AgentAvatarButton({ agentId, name, avatar, size, onPick, phone }: {
  agentId: string; name: string; avatar: string | null; size: number; onPick: (file: File) => Promise<void>; phone?: boolean
}) {
  const { t } = useTranslation('agents')
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const current = faceImageUrl(identityFace({ id: agentId, avatar, type: 'agent' }), 'agent-details')
  const index = current ? agentFaceChoices.indexOf(current) : -1
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const change = async (choice: File | number) => {
    if (busy) return
    setBusy(true)
    try {
      const file = typeof choice === 'number' ? await bundledPicture(agentFaceChoices[choice]) : choice
      setPreview(URL.createObjectURL(file))
      await onPick(file)
    } catch {
      toast({ title: t('settings.profile.saveFailed'), tier: 'warning' })
    } finally {
      setPreview(null)
      setBusy(false)
    }
  }
  return (
    <AgentAvatarPicker testId="agent-details-avatar" phone={phone} face={index < 0 ? undefined : index}
      className="relative block cursor-pointer rounded-[var(--radius-avatar)]" busy={busy} onFace={change} onFile={change}>
      <Avatar name={name} avatarUrl={preview ?? avatar} seed={agentId} size={size} isAgent />
    </AgentAvatarPicker>
  )
}

/**
 * Press the bio (or 添加简介) to write it in place: Enter or leaving saves, Escape keeps the old one. One that could not be
 * saved stays in its box, to be sent again or given up.
 */
export function AgentBio({ bio, onSave }: { bio: string; onSave: (bio: string) => Promise<boolean> }) {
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
  const box = `w-full max-w-[300px] rounded-[var(--radius-control)] text-center text-[length:var(--font-body)] leading-[var(--lh-body)] [overflow-wrap:anywhere]`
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
