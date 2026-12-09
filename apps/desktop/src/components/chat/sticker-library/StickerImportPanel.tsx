import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { prepareSticker, safeStickerName, STICKER_IMPORT_ACCEPT } from '@/lib/stickers/customStickerImage'
import { splitStickerTags, stickerLibraryFault, trimmedStickerLabel, type StickerCollection, type StickerLibraryFault } from '@/lib/stickers/stickerLibraryModels'
import { reconcileStickerImport, stickerOwnerSignal } from '@/lib/stickers/stickerLibraryRepository'
import { addImportFiles, executeImport, type ImportRow, type QueueLimit } from './stickerImportPlan'
import { StickerCollectionSelect, StickerTextFields } from './StickerLibraryFields'
import { StickerImage } from './StickerImage'
import { secondaryText } from './stickerLibraryStyles'

interface ImportProps {
  userId: string; initialFiles?: File[]; initialPreview?: Blob; fixedSource?: boolean; beforeCommit?: (signal: AbortSignal) => Promise<void>
  collections: StickerCollection[]; onComplete: () => void
}

function QueueEntry({ row, disabled, open, preview, previewLoading, onToggle, onEdit, onRemove }: {
  row: ImportRow; disabled: boolean; open: boolean; preview?: Blob; previewLoading: boolean; onToggle: () => void; onEdit: (change: Partial<ImportRow>) => void; onRemove: () => void
}) {
  const { t } = useTranslation('stickerLibrary')
  return <li className="min-w-0 border-b border-[var(--border)] py-2">
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <span className="min-w-0 flex-1 truncate text-sm" title={row.name}>{row.name}</span>
      <span className={secondaryText}>{t(`statuses.${row.status}`)}</span>
      {row.status === 'queued' && <Button size="sm" variant="ghost" aria-expanded={open} disabled={disabled || previewLoading} onClick={onToggle}>
        {t('edit', { name: row.name })}
      </Button>}
      <Button size="sm" variant="ghost" disabled={disabled} onClick={onRemove}>{t('remove')}</Button>
    </div>
    {open && row.status === 'queued' && <div className="pt-2">
      {preview && <StickerImage source={preview} className="mx-auto size-24 object-contain" />}
      <StickerTextFields name={row.name} tags={row.tagInput} disabled={disabled}
        onName={name => onEdit({ name })} onTags={tagInput => onEdit({ tagInput })} />
    </div>}
  </li>
}

function ImportControls({ running, pending, unknown, onConfirm, onReconcile, onClear }: {
  running: boolean; pending: number; unknown: number; onConfirm: () => void; onReconcile: () => void; onClear: () => void
}) {
  const { t } = useTranslation('stickerLibrary')
  return <div className="flex flex-wrap items-center gap-2">
    {unknown > 0 ? <Button size="sm" variant="primary" disabled={running} onClick={onReconcile}>{t('confirmRetry')}</Button>
      : <Button size="sm" variant="primary" disabled={running || !pending} onClick={onConfirm}>{t('confirmUpload', { count: pending })}</Button>}
    <Button size="sm" variant="ghost" disabled={running || unknown > 0} onClick={onClear}>{t('clearResults')}</Button>
  </div>
}

export function StickerImportPanel({ userId, initialFiles, initialPreview, fixedSource, beforeCommit, collections, onComplete }: ImportProps) {
  const { t } = useTranslation('stickerLibrary')
  const input = useRef<HTMLInputElement>(null)
  const controller = useRef<AbortController | null>(null)
  const [rows, setRows] = useState(() => addImportFiles([], initialFiles ?? []).rows)
  const [preview, setPreview] = useState<{ id: string; blob: Blob }>()
  const [previewLoading, setPreviewLoading] = useState(false)
  const alive = useRef(true)
  const [openId, setOpenId] = useState(() => initialFiles?.length === 1 ? 'initial' : null)
  const [limit, setLimit] = useState<QueueLimit>()
  const [fault, setFault] = useState<StickerLibraryFault>()
  const [running, setRunning] = useState(false)
  const [collectionId, setCollectionId] = useState<string | null>(null)
  const unknown = rows.filter(row => row.status === 'unknown')
  const queued = rows.filter(row => row.status === 'queued')
  const completed = rows.length - queued.length - rows.filter(row => row.status === 'working').length
  const editing = openId === 'initial' ? rows[0]?.id : openId

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; controller.current?.abort() }
  }, [])

  const toggleReview = (row: ImportRow) => {
    if (editing === row.id) { setOpenId(null); return }
    setOpenId(row.id)
    if (row.file === initialFiles?.[0] && initialPreview) return
    setPreviewLoading(true)
    // A click asks only for a local decode of this selected File. Never fetch media in an effect.
    void prepareSticker(row.file).then(prepared => {
      if (alive.current) setPreview({ id: row.id, blob: prepared.thumbnail })
    }, () => undefined).finally(() => { if (alive.current) setPreviewLoading(false) })
  }

  const edit = (id: string, change: Partial<ImportRow>) => setRows(previous => previous.map(row => row.id === id ? { ...row, ...change } : row))
  const add = (files: readonly File[]) => {
    if (controller.current) return
    const next = addImportFiles(rows, files)
    setRows(next.rows)
    setLimit(next.limit)
  }

  const withRequest = async (work: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) return
    const local = new AbortController()
    controller.current = local
    setRunning(true); setFault(undefined)
    try { await work(stickerOwnerSignal(userId, local.signal)) }
    catch (error) {
      if (!local.signal.aborted) {
        const reason = stickerLibraryFault(error)
        if (reason === 'sourceChanged' || reason === 'revoked') { setRows([]); setOpenId(null) }
        setFault(reason)
      }
    }
    finally { controller.current = null; if (!local.signal.aborted) setRunning(false) }
  }

  const run = () => void withRequest(async signal => {
    setOpenId(null)
    try {
      await executeImport(userId, queued, { signal, beforeCommit, report: (id, status) => edit(id, { status }),
        prepareFields: row => ({ name: trimmedStickerLabel(row.name) || safeStickerName(row.file.name), tags: splitStickerTags(row.tagInput), collectionId }),
      })
    } finally { if (!signal.aborted) onComplete() }
  })

  const reconcile = () => void withRequest(async signal => {
    const receipts = await reconcileStickerImport(userId, unknown.map(row => row.id), signal)
    const found = new Map(receipts.map(result => [result.id, result.status]))
    signal.throwIfAborted()
    for (const row of unknown) edit(row.id, { status: found.get(row.id) ?? 'notFound' })
    onComplete()
  })

  return <section className="grid min-w-0 gap-2" aria-label={t('import')} aria-busy={running}>
    <p className={secondaryText}>{t('importNotice')} {t('importRights')}</p>
    {!fixedSource && <div className="grid place-items-center gap-1 rounded-[var(--radius-control)] border border-dashed border-[var(--border-strong)] p-3 text-center"
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); add(Array.from(e.dataTransfer.files)) }}>
      <input type="file" ref={input} multiple hidden accept={STICKER_IMPORT_ACCEPT} onChange={e => {
        add(Array.from(e.currentTarget.files ?? []))
        e.currentTarget.value = ''
      }} />
      <Button size="sm" variant="secondary" disabled={running} onClick={() => input.current?.click()}>{t('selectFiles')}</Button>
      <span className={secondaryText}>{t('dropHere')}</span>
      <span className={secondaryText}>{t('formats')}</span>
    </div>}
    <StickerCollectionSelect value={collectionId} collections={collections} disabled={running} onChange={setCollectionId} />
    {limit && <p role="alert" className={secondaryText}>{t(limit)}</p>}
    {fault && <p role="alert" className={secondaryText}>{t(`faults.${fault}`)}</p>}
    {rows.length > 0 && <>
      <p role="status" className={secondaryText}>{t('uploadedCount', { count: completed, total: rows.length })}</p>
      <ul className="max-h-52 overflow-y-auto">
        {rows.map(row => <QueueEntry key={row.id} row={row} disabled={running} open={editing === row.id}
          preview={row.file === initialFiles?.[0] ? initialPreview ?? (preview?.id === row.id ? preview.blob : undefined) : preview?.id === row.id ? preview.blob : undefined}
          previewLoading={previewLoading} onEdit={change => edit(row.id, change)} onToggle={() => toggleReview(row)}
          onRemove={() => setRows(previous => previous.filter(entry => entry.id !== row.id))} />)}
      </ul>
      <ImportControls running={running} pending={queued.length} unknown={unknown.length} onConfirm={run} onReconcile={reconcile}
        onClear={() => setRows(previous => previous.filter(row => row.status === 'queued'))} />
    </>}
  </section>
}
