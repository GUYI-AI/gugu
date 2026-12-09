import { useTranslation } from 'react-i18next'
import type { StickerCollection } from '@/lib/stickers/stickerLibraryModels'
import { focusStickerField } from './stickerLibraryFocus'
import { libraryField, secondaryText } from './stickerLibraryStyles'
import './stickerLibraryCatalog'

export function StickerCollectionSelect({ value, collections, disabled, includeAll, onChange }: {
  value: string | null; collections: StickerCollection[]; disabled?: boolean; includeAll?: boolean; onChange: (id: string | null) => void
}) {
  const { t } = useTranslation('stickerLibrary')
  return <label className={secondaryText}>
    {t('collection')}
    <select aria-label={t('chooseCollection')} className={libraryField} value={value ?? ''} disabled={disabled} onChange={e => onChange(e.currentTarget.value || null)}>
      <option value="">{t(includeAll ? 'allCollections' : 'uncategorized')}</option>
      {collections.map(group => <option key={group.id} value={group.id}>{group.name} ({group.count})</option>)}
    </select>
  </label>
}

export function StickerTextFields({ name, tags, onName, onTags, disabled, focusName }: {
  name: string; tags: string; onName: (value: string) => void; onTags: (value: string) => void; disabled?: boolean; focusName?: boolean
}) {
  const { t } = useTranslation('stickerLibrary')
  return <div className="grid min-w-0 gap-2">
    <label className={secondaryText}>{t('name')}<input ref={focusName ? focusStickerField : undefined} required maxLength={128} value={name} autoComplete="off" disabled={disabled}
      className={libraryField} onChange={e => onName(e.currentTarget.value)} /></label>
    <label className={secondaryText}>{t('tags')}<input maxLength={256} value={tags} autoComplete="off" disabled={disabled}
      className={libraryField} onChange={e => onTags(e.currentTarget.value)} /></label>
  </div>
}
