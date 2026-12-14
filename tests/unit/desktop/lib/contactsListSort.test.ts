import { expect, it } from 'vitest'
import { groupContacts, PINNED_CONTACTS_SECTION } from '../../../../apps/desktop/src/lib/contactsListSort'

it('indexes the first full Han character in names and aliases without disturbing pins or equal names', () => {
  const contact = (id: string, display_name: string, alias?: string) => ({ id, display_name, alias, avatar: null })
  const groups = groupContacts([
    contact('name', '𬀩华'), contact('alias', 'Aaron', '  𬀩华  '),
    contact('pin', '王'), contact('latin', 'bob'), contact('han', '林'), contact('emoji', '🙂'),
  ], person => person.id === 'pin')
  expect(groups.map(({ letter, items }) => [letter, items.map(item => item.id)])).toEqual([
    [PINNED_CONTACTS_SECTION, ['pin']], ['B', ['latin']], ['L', ['han']], ['W', ['name', 'alias']], ['#', ['emoji']],
  ])
})
