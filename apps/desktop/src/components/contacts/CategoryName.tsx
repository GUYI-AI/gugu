import { useState } from 'react'
import { saveCategories } from '@/lib/contactCategories'
import type { ContactCategory } from '@/lib/contactGrouping'
import { NameEditSheet } from './AliasSheet'
import { ct } from './contactsPanelStyles'

export function CategoryName({ category, members = [], onCreated, onClose }: {
  category?: ContactCategory
  members?: readonly string[]
  onCreated?: (id: string) => void
  onClose: () => void
}) {
  const [id] = useState(() => category?.id ?? crypto.randomUUID())
  const save = async (name: string) => {
    try {
      await saveCategories([category ? { kind: 'rename', id, name } : { kind: 'create', id, name, members }])
    } catch (error) {
      if (error instanceof Error && error.message === 'duplicate_category_name') throw new Error(ct('categories.duplicate'))
      throw error
    }
    if (!category) onCreated?.(id)
  }
  return <NameEditSheet title={ct(category ? 'categories.rename' : 'categories.create')} label={ct('categories.name')}
    placeholder={ct('categories.name')} value={category?.name ?? ''} maxLength={40} onSave={save} onClose={onClose}
    ids={{ sheet: 'category-name-sheet', input: 'category-name', save: 'category-save' }} />
}
