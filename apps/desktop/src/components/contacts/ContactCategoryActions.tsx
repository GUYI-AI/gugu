import { useState } from 'react'
import { contactCategories, saveCategories } from '@/lib/contactCategories'
import type { ContactCategory } from '@/lib/contactGrouping'
import { confirmDanger } from '@/lib/confirmDanger'
import { Pencil, Plus, Tag, Trash } from '@/lib/icons'
import { useReplica, valueOf } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { useToast } from '../toastContext'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem, MenuSeparator, MenuSubmenu, useMenuSearch } from '../ui/Menu'
import { ReadFailed } from '../ui/ReadFailed'
import { RefreshFailed } from '../ui/RefreshFailed'
import { SectionLabel } from '../ui/SectionLabel'
import { CategoryName } from './CategoryName'
import { CategoryMembers } from './CategoryPicker'
import { ct } from './contactsPanelStyles'

export function CategoryHeading({ onCreated, active = true }: { onCreated: (id: string) => void; active?: boolean }) {
  const [creating, setCreating] = useState(false)
  const reading = useReplica(contactCategories, active ? [] : null)
  return <>
    <SectionLabel className="!mt-3" trailing={
      <IconButton size="sm" aria-label={ct('categories.create')} data-testid="category-create"
        disabled={reading.state !== 'value'} onClick={() => setCreating(true)}><Plus /></IconButton>
    }>{ct('categories.heading')}</SectionLabel>
    {reading.state === 'error' ? <ReadFailed kind="block" message={ct('categories.failed')} onRetry={reading.retry} />
      : <RefreshFailed reading={reading} />}
    {creating && active && <CategoryName onCreated={onCreated} onClose={() => setCreating(false)} />}
  </>
}

export function CategoryActions({ category, mobile = false }: { category: ContactCategory; mobile?: boolean }) {
  const [editing, setEditing] = useState<'name' | 'members' | null>(null)
  const { toast } = useToast()
  const close = () => setEditing(null)
  const remove = async () => {
    if (!await confirmDanger({ title: ct('categories.confirm', { name: category.name }),
      description: ct('categories.explain'), confirmLabel: ct('categories.delete') })) return
    try {
      await saveCategories([{ kind: 'delete', id: category.id }])
    } catch (error) {
      toast(ct('categories.writeFailed'), 'error', messageForUser(error))
    }
  }
  const add = () => setEditing('members')
  const rename = () => setEditing('name')
  return <>
    {mobile ? <>
      <IconButton aria-label={ct('categories.members')} onClick={add}><Plus /></IconButton>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger render={<IconButton aria-label={ct('categories.edit')}><Pencil /></IconButton>} />
        <DropdownMenu.Content>
          <MenuItem icon={<Pencil size={16} />} onClick={rename}>{ct('categories.rename')}</MenuItem>
          <MenuItem danger icon={<Trash size={16} />} onClick={() => void remove()}>{ct('categories.delete')}</MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </> : <>
      <Button size="sm" onClick={add}><Plus size={16} />{ct('categories.members')}</Button>
      <IconButton aria-label={ct('categories.rename')} onClick={rename}><Pencil /></IconButton>
      <IconButton aria-label={ct('categories.delete')} onClick={() => void remove()}><Trash /></IconButton>
    </>}
    {editing === 'name' && <CategoryName category={category} onClose={close} />}
    {editing === 'members' && <CategoryMembers category={category} onClose={close} />}
  </>
}

export function CategoryMenu({ member, onCreate }: { member: string; onCreate: () => void }) {
  const reading = useReplica(contactCategories, [])
  const { toast } = useToast()
  const { search, shown } = useMenuSearch(valueOf(reading) ?? [], item => item.name)
  const toggle = async (id: string, checked: boolean) => {
    try {
      await saveCategories([{ kind: 'members', id, add: checked ? [] : [member], remove: checked ? [member] : [] }])
    } catch (error) {
      toast(ct('categories.writeFailed'), 'error', messageForUser(error))
    }
  }
  return <MenuSubmenu icon={<Tag size={15} />} label={ct('categories.add')} data-testid="contact-row-category" search={search}>
    <RefreshFailed reading={reading} />
    {shown.map(item => {
      const checked = item.members.includes(member)
      return <MenuItem key={item.id} checked={checked} onClick={() => void toggle(item.id, checked)}>{item.name}</MenuItem>
    })}
    {shown.length > 0 && <MenuSeparator />}
    <MenuItem icon={<Plus size={15} />} disabled={reading.state !== 'value'} closeOnClick={false} onClick={onCreate}>
      {ct('categories.create')}
    </MenuItem>
  </MenuSubmenu>
}
