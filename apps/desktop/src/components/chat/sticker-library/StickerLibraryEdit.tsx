import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { splitStickerTags, trimmedStickerLabel, type StickerCollection, type StickerLibraryItem, type StickerMeta } from '@/lib/stickers/stickerLibraryModels'
import { StickerCollectionSelect, StickerTextFields } from './StickerLibraryFields'
import { focusStickerField } from './stickerLibraryFocus'
import { StickerImage } from './StickerImage'
import { libraryField, secondaryText } from './stickerLibraryStyles'

export function StickerLibraryEdit({ item, collections, disabled, onCancel, onSave, onDelete }: {
  item: StickerLibraryItem; collections: StickerCollection[]; disabled: boolean; onCancel: () => void
  onSave: (next: StickerMeta) => void; onDelete: () => void
}) {
  const { t } = useTranslation('stickerLibrary')
  const [name, setName] = useState(item.name)
  const [tags, setTags] = useState(item.tags.join(', '))
  const [collectionId, setCollectionId] = useState(item.collectionId)
  const [favorite, setFavorite] = useState(item.favorite)
  const [removing, setRemoving] = useState(false)
  const label = trimmedStickerLabel(name)

  return <form className="grid min-w-0 gap-2" onSubmit={e => {
    e.preventDefault()
    if (!disabled && !removing && label) onSave({ name: label, tags: splitStickerTags(tags), collectionId, favorite })
  }}>
    <div className="flex items-center gap-2">
      <StickerImage source={item.thumbnail} className="size-14 shrink-0 object-contain" />
      <span className="min-w-0 truncate text-sm">{item.name}</span>
    </div>
    <StickerTextFields focusName name={name} tags={tags} onName={setName} onTags={setTags} disabled={disabled} />
    <StickerCollectionSelect value={collectionId} collections={collections} disabled={disabled} onChange={setCollectionId} />
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={favorite} disabled={disabled} onChange={e => setFavorite(e.currentTarget.checked)} />{t('favorite')}
    </label>
    {removing ? <div role="group" aria-label={t('deleteSticker')} className="grid gap-1">
      <p className={secondaryText}>{t('confirmSticker', { name: item.name })}</p>
      <div className="flex gap-1">
        <Button size="sm" variant="danger" disabled={disabled} onClick={onDelete}>{t('deleteSticker')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setRemoving(false)}>{t('cancel')}</Button>
      </div>
    </div> : <div className="flex flex-wrap gap-1">
      <Button type="submit" size="sm" variant="primary" disabled={disabled || !label}>{t('save')}</Button>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setRemoving(true)}>{t('deleteSticker')}</Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>{t('back')}</Button>
    </div>}
  </form>
}

export type CollectionEdit = { id: string; revision: number | null; name: string | null; delete: boolean }

export function StickerCollectionEdit({ collection, disabled, onCancel, onSave }: {
  collection: StickerCollection | null; disabled: boolean; onCancel: () => void; onSave: (change: CollectionEdit) => void
}) {
  const { t } = useTranslation('stickerLibrary')
  const [name, setName] = useState(collection?.name ?? '')
  const [removing, setRemoving] = useState(false)
  const label = trimmedStickerLabel(name, 40)
  const title = collection ? t('renameCollection') : t('newCollection')

  return <form className="grid min-w-0 gap-2" aria-label={title} onSubmit={e => {
    e.preventDefault()
    if (!disabled && !removing && label) onSave({ id: collection?.id ?? crypto.randomUUID(), revision: collection?.revision ?? null, name: label, delete: false })
  }}>
    <h3 className="text-sm font-medium">{title}</h3>
    <label className={secondaryText}>{t('collectionName')}<input ref={focusStickerField} value={name} maxLength={80} autoComplete="off" required disabled={disabled}
      className={libraryField} onChange={e => setName(e.currentTarget.value)} /></label>
    {removing && collection ? <div className="grid gap-1">
      <p className={secondaryText}>{t('confirmCollection', { name: collection.name })}</p>
      <div className="flex gap-1">
        <Button size="sm" variant="danger" disabled={disabled} onClick={() => onSave({ id: collection.id, revision: collection.revision, name: null, delete: true })}>
          {t('deleteCollection')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setRemoving(false)}>{t('cancel')}</Button>
      </div>
    </div> : <div className="flex flex-wrap gap-1">
      <Button type="submit" size="sm" variant="primary" disabled={disabled || !label}>{t(collection ? 'save' : 'create')}</Button>
      {collection && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setRemoving(true)}>{t('deleteCollection')}</Button>}
      <Button size="sm" variant="ghost" onClick={onCancel}>{t('back')}</Button>
    </div>}
  </form>
}
