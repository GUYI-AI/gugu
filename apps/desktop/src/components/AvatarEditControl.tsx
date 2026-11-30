import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './ui/Button'
import { Sheet } from './ui/Sheet'

/**
 * A face its editor may change (a group's for its managers, an agent's for its owner): the face itself is the button —
 * a click opens 「修改头像」, an image dropped on it goes in at once. Without the right it is only the face.
 * `onOpen`: the face is changed elsewhere (the assistant's 形象 studio) — a click goes there, nothing is dropped.
 */
export function AvatarEditControl({ face, editorFace, canEdit, busy, hasPicture, label, onFile, onReset, onOpen, square, testId, editorPrefix }: {
  face: ReactNode
  /** The face drawn large in the editor. */
  editorFace: ReactNode
  canEdit: boolean
  busy: boolean
  /** A picture of its own is set: 「恢复默认」 has something to undo. */
  hasPicture: boolean
  /** What clicking does, said on hover and to a screen reader. */
  label: string
  onFile: (file: File) => Promise<void>
  onReset: () => Promise<void>
  onOpen?: () => void
  square?: boolean
  testId: string
  /** The editor's test ids: `<prefix>-editor`, `<prefix>-upload`, `<prefix>-reset`. */
  editorPrefix: string
}) {
  const { t } = useTranslation('messaging')
  const [editing, setEditing] = useState(false)
  const [dragging, setDragging] = useState(false)
  if (!canEdit) return <span data-testid={testId}>{face}</span>
  return <>
    <Button variant="ghost" data-testid={testId} aria-label={label} title={label}
      disabled={busy} onClick={() => (onOpen ? onOpen() : setEditing(true))}
      onDragOver={(event) => { if (onOpen) return; event.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => { if (onOpen) return; event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) void onFile(file) }}
      className={`relative grid h-fit min-h-0 w-fit shrink-0 cursor-pointer max-[719px]:min-h-0 place-items-center overflow-hidden border-0 bg-transparent p-0 disabled:cursor-default ${square ? 'rounded-[var(--radius-2xl)]' : 'rounded-full'} ${dragging ? 'outline-1 outline-dashed outline-[var(--primary)]' : ''}`}>
      {face}
      {busy && <span className="absolute inset-0 grid place-items-center bg-[var(--bg-overlay-modal)] text-[length:var(--font-caption)] text-[var(--color-white)]">{t('group.settings.uploading')}</span>}
    </Button>
    {editing && <AvatarEditorSheet face={editorFace} busy={busy} hasPicture={hasPicture} prefix={editorPrefix}
      onFile={onFile} onReset={onReset} onClose={() => setEditing(false)} />}
  </>
}

/** 「修改头像」: a picture of one's own, or back to the default face. The default face itself is not editable. */
function AvatarEditorSheet({ face, busy, hasPicture, prefix, onFile, onReset, onClose }: {
  face: ReactNode
  busy: boolean
  hasPicture: boolean
  prefix: string
  onFile: (file: File) => Promise<void>
  onReset: () => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const fileInput = useRef<HTMLInputElement>(null)
  return (
    <Sheet onClose={() => { if (!busy) onClose() }} desktopWidth="min(360px, 100%)" mobileFitContent testId={`${prefix}-editor`} ariaLabel={t('group.settings.avatarEditor.title')}>
      <div className="flex flex-col items-center gap-4 !p-5">
        <h3 className="m-0 self-start text-[length:var(--font-heading)] font-semibold text-[var(--text-primary)]">{t('group.settings.avatarEditor.title')}</h3>
        {face}
        <input ref={fileInput} type="file" accept="image/*" hidden
          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void onFile(file).then(onClose) }} />
        <div className="flex w-full flex-col gap-2">
          <Button variant="primary" data-testid={`${prefix}-upload`} disabled={busy} onClick={() => fileInput.current?.click()}>{t('group.settings.avatarEditor.upload')}</Button>
          <Button variant="ghost" data-testid={`${prefix}-reset`} disabled={busy || !hasPicture} onClick={() => { void onReset().then(onClose) }}>{t('group.settings.avatarEditor.reset')}</Button>
        </div>
      </div>
    </Sheet>
  )
}
