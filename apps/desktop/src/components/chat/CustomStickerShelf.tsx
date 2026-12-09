import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import type { StickerCollection, StickerLibraryFault, StickerLibraryFilter, StickerLibraryItem, StickerMutationResult } from '@/lib/stickers/stickerLibraryModels'
import { markStickerPicked, removeSticker, stageStickerFile, updateSticker, writeStickerCollection } from '@/lib/stickers/stickerLibraryRepository'
import { StickerImportPanel } from './sticker-library/StickerImportPanel'
import { StickerLibraryBrowse } from './sticker-library/StickerLibraryBrowse'
import { StickerLibraryPreview } from './sticker-library/StickerLibraryPreview'
import { StickerCollectionEdit, StickerLibraryEdit, type CollectionEdit } from './sticker-library/StickerLibraryEdit'
import { useStickerLibrary } from './sticker-library/useStickerLibrary'
import { mustRefresh, useStickerLibraryAction, type LibraryNotice } from './sticker-library/useStickerLibraryAction'
import { useBrowseFocus } from './sticker-library/stickerLibraryFocus'
import { secondaryText } from './sticker-library/stickerLibraryStyles'
import './sticker-library/stickerLibraryCatalog'

interface Props { userId: string; onPickFile: (file: File) => boolean | void | Promise<boolean | void> }
type Editor = { type: 'sticker' | 'preview'; item: StickerLibraryItem } | { type: 'collection'; group: StickerCollection | null }
type Position = 'first' | 'current'

export function CustomStickerShelf(props: Props) {
  return props.userId.trim() ? <AccountStickerLibrary key={props.userId} {...props} /> : null
}

function ShelfHeader({ managing, importing, disabled, busy, onManage, onImport, onRefresh }: {
  managing: boolean; importing: boolean; disabled: boolean; busy: boolean; onManage: () => void; onImport: () => void; onRefresh: () => void
}) {
  const { t } = useTranslation('stickerLibrary')
  return <header className="grid gap-1">
    <p className="text-sm font-semibold">{t('title')}</p>
    <p className={secondaryText}>{t('scope')} · {t('stagesDraft')}</p>
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="secondary" disabled={disabled && !importing} aria-pressed={importing} onClick={onImport}>{t(importing ? 'back' : 'import')}</Button>
      {!importing && <Button size="sm" variant="ghost" disabled={disabled} aria-pressed={managing} onClick={onManage}>{t(managing ? 'done' : 'manage')}</Button>}
      {!importing && <Button size="sm" variant="ghost" disabled={busy} onClick={onRefresh}>{t('refresh')}</Button>}
    </div>
  </header>
}

function ShelfStatus({ fault, notice, loading, pageReset }: { fault?: StickerLibraryFault; notice?: LibraryNotice; loading: boolean; pageReset: boolean }) {
  const { t } = useTranslation('stickerLibrary')
  if (fault) return <>
    {notice && 'result' in notice && notice.result === 'ok' && <p role="status" className={secondaryText}>{t('savedNeedsRefresh')}</p>}
    <p role="alert" className={secondaryText}>{t(`faults.${fault}`)}</p>
  </>
  if (notice && 'fault' in notice) return <p role="alert" className={secondaryText}>{t(`faults.${notice.fault}`)}</p>
  if (loading) return <p role="status" className={secondaryText}>{t('loading')}</p>
  if (notice && 'result' in notice) return <p role={notice.result === 'ok' ? 'status' : 'alert'} className={secondaryText}>
    {t(`mutations.${notice.result}`)}{pageReset && ` ${t('pageReset')}`}</p>
  return pageReset ? <p role="status" className={secondaryText}>{t('pageReset')}</p> : null
}

function useShelfOperations(userId: string, onPickFile: Props['onPickFile'], onChanged: (position: Position) => void, onSaved: () => void) {
  const action = useStickerLibraryAction()

  const pick = (item: StickerLibraryItem) => void action.run(async signal => {
    const file = await stageStickerFile(userId, item.id, signal)
    signal.throwIfAborted()
    // An implementation may return false when the destination changed or the file cannot be staged.
    if (await onPickFile(file) === false) return
    // Recency is preference metadata, not a send and not required for staging to succeed.
    void markStickerPicked(userId, item.id).catch(() => undefined)
  })
  const mutate = (write: (signal: AbortSignal) => Promise<StickerMutationResult>, edited: boolean, position: Position) => void action.run(async signal => {
    const result = await write(signal)
    signal.throwIfAborted()
    action.setNotice({ result })
    if (result === 'ok') {
      if (edited) onSaved()
      onChanged(position)
    }
  })
  return { ...action, pick, mutate }
}

function AccountStickerLibrary({ userId, onPickFile }: Props) {
  const { t } = useTranslation('stickerLibrary')
  const [filter, setFilter] = useState<StickerLibraryFilter>({ view: 'all', collectionId: null, query: '' })
  const [managing, setManaging] = useState(false)
  const [importing, setImporting] = useState(false)
  const [editor, setEditor] = useState<Editor>()
  const [pageReset, setPageReset] = useState(false)
  const library = useStickerLibrary(userId, filter)
  const recheck = (position: Position) => {
    setPageReset(position === 'first' && library.pageNumber > 1)
    library.refresh(position)
  }
  const operations = useShelfOperations(userId, onPickFile, recheck, () => setEditor(undefined))
  const denied = library.fault === 'revoked' || library.fault === 'requiresMigration'
  const busy = operations.busy || library.busy
  const disabled = busy || !!library.fault || mustRefresh(operations.notice)
  const focus = useBrowseFocus(!!editor || importing, disabled, filter.view)
  const refresh = () => {
    setEditor(undefined)
    operations.setNotice(undefined)
    recheck('first')
  }
  const browse = (next: StickerLibraryFilter) => { setPageReset(false); setFilter(next); library.first() }
  const movePage = (step: () => void) => { setPageReset(false); operations.setNotice(undefined); step() }
  const open = (next: Editor | undefined) => {
    if (next?.type === 'collection') focus.restore.current = `[data-library-collection="${next.group ? 'edit' : 'new'}"]`
    else if (next) focus.restore.current = `[data-library-item="${next.item.id}"] [data-library-card]`
    setEditor(next)
  }
  const favorite = (item: StickerLibraryItem) => {
    if (filter.view === 'favorite') focus.restore.current = `[data-library-item="${item.id}"] [data-library-favorite]`
    operations.mutate(signal => updateSticker(userId, item, { ...item, favorite: !item.favorite }, signal), false, filter.view === 'favorite' ? 'first' : 'current')
  }

  const saveCollection = (edit: CollectionEdit) => operations.mutate(async signal => {
    const result = await writeStickerCollection(userId, edit, signal)
    if (result === 'ok' && edit.delete) setFilter(current => current.collectionId === edit.id ? { ...current, collectionId: null } : current)
    return result
  }, true, edit.delete ? 'first' : 'current')

  return <section ref={focus.shell} className="flex min-w-0 flex-col gap-2 px-1" aria-label={t('title')} aria-busy={busy}>
    <ShelfHeader managing={managing} importing={importing} disabled={disabled} busy={busy}
      onManage={() => { setManaging(value => !value); setEditor(undefined) }} onImport={() => setImporting(value => !value)} onRefresh={refresh} />
    <ShelfStatus fault={library.fault} notice={operations.notice} loading={library.busy} pageReset={pageReset} />
    {!denied && <ShelfBody userId={userId} importing={importing} filter={filter} editor={editor} managing={managing} disabled={disabled}
      library={library} operations={operations} setEditor={open} setFilter={browse} saveCollection={saveCollection} onFavorite={favorite} movePage={movePage} />}
  </section>
}

function ShelfBody({ userId, importing, filter, editor, managing, disabled, library, operations, setEditor, setFilter, saveCollection, onFavorite, movePage }: {
  userId: string; importing: boolean; filter: StickerLibraryFilter; editor?: Editor; managing: boolean; disabled: boolean
  library: ReturnType<typeof useStickerLibrary>; operations: ReturnType<typeof useShelfOperations>
  setEditor: (next: Editor | undefined) => void; setFilter: (next: StickerLibraryFilter) => void; saveCollection: (edit: CollectionEdit) => void
  onFavorite: (item: StickerLibraryItem) => void; movePage: (step: () => void) => void
}) {
  const collections = library.overview?.collections ?? []
  if (importing) return <StickerImportPanel userId={userId} collections={collections} onComplete={library.refresh} />
  if (editor?.type === 'collection') return <StickerCollectionEdit collection={editor.group} disabled={disabled}
    onCancel={() => setEditor(undefined)} onSave={saveCollection} />
  if (editor?.type === 'sticker') return <StickerLibraryEdit item={editor.item} collections={collections} disabled={disabled}
    onCancel={() => setEditor(undefined)}
    onSave={fields => operations.mutate(signal => updateSticker(userId, editor.item, fields, signal), true,
      filter.collectionId || filter.query.trim() || filter.view === 'favorite' ? 'first' : 'current')}
    onDelete={() => operations.mutate(signal => removeSticker(userId, editor.item, signal), true, 'first')} />
  if (editor?.type === 'preview') return <StickerLibraryPreview key={editor.item.id} userId={userId} item={editor.item} busy={disabled}
    onBack={() => setEditor(undefined)} onStage={() => operations.pick(editor.item)} />
  return <StickerLibraryBrowse filter={filter} overview={library.overview} page={library.page} managing={managing} disabled={disabled}
    setFilter={setFilter} pagination={library} movePage={movePage}
    onCollection={group => setEditor({ type: 'collection', group })}
    onPick={item => setEditor({ type: managing ? 'sticker' : 'preview', item })} onQuickStage={operations.pick}
    onFavorite={onFavorite} />
}
