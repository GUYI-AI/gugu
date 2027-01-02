import { describe, expect, it } from 'vitest'
import { chatKey, personKey, categoryRows, editCategories, readCategories, type ContactCategory } from '@/lib/contactGrouping'
import { groupByInitial, PINNED_CONTACTS_SECTION } from '@/lib/contactsListSort'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'

const person = personKey('same-id')
const room = chatKey('same-id')
const project: ContactCategory = { id: 'project', name: 'Project', members: [room, person, personKey('gone')] }

describe('private contact groups', () => {
  it('one person and chat may be in several groups, without duplicating or reviving anyone', () => {
    const groups = editCategories([project], { kind: 'create', name: '  Team  ', id: 'other', members: [room, person, person] })
    const people = [{ id: 'same-id', alias: 'Alice' }, { id: 'other' }]
    const chats = [{ id: 'same-id', alias: 'Reading' }]
    expect(groups[1]).toEqual({ id: 'other', name: 'Team', members: [room, person] })
    for (const category of groups) {
      const shown = categoryRows(category, people, chats)
      expect(shown.people).toEqual([people[0]])
      expect(shown.groups).toEqual(chats)
      expect(categoryRows(category, people, []).groups).toEqual([])
    }
    expect(editCategories(groups, { kind: 'delete', id: 'other' })).toEqual([project])
  })

  it('shares one person key across agent sessions and preserves it through an older client edit', () => {
    const agent = { id: 'garden-bot' }
    const ref = personKey(agent.id)
    const saved = editCategories([project], { kind: 'members', id: project.id, add: [ref, ref], remove: [] })
    const [edited] = editCategories(readCategories(saved), { kind: 'members', id: project.id, add: [personKey('bob')], remove: [] })
    expect(edited!.members).toEqual([...project.members, 'person:garden-bot', 'person:bob'])
    expect(categoryRows(edited!, [], [], [agent]).agents).toEqual([agent])
    expect(categoryRows(edited!, [], [], []).agents).toEqual([])
  })

  it('replays just the local checks on top of another device’s rename and additions', () => {
    const local = { kind: 'members' as const, id: project.id, add: [chatKey('new')], remove: [person] }
    const added = editCategories([project], { kind: 'members', id: project.id, add: [personKey('remote')], remove: [] })
    const renamed = editCategories(added, { kind: 'rename', id: project.id, name: 'Renamed' })
    const edited = editCategories(renamed, local)
    expect(edited).toEqual([{ id: project.id, name: 'Renamed', members: [room, personKey('gone'), personKey('remote'), chatKey('new')] }])
    expect(editCategories(edited, local)).toEqual(edited)
    expect(() => editCategories([], local)).toThrow()
    expect(project.members).toEqual([room, person, personKey('gone')])
  })

  it('distinguishes a missing setting from a corrupt one and prevents duplicate names', () => {
    expect(readCategories(undefined)).toEqual([])
    expect(() => readCategories(null)).toThrow()
    expect(() => readCategories([project, project])).toThrow()
    expect(() => readCategories([{ ...project, members: ['not-a-key'] }])).toThrow()
    expect(() => editCategories([project], { kind: 'create', name: ' Project ', id: 'other', members: [] })).toThrow()
    expect(() => editCategories([project], { kind: 'rename', name: '  ', id: project.id })).toThrow()
  })

  it('indexes displayed group aliases by pinyin, with pins first and symbols last', () => {
    const rows = [{ name: 'Zed', alias: '林' }, { name: '!' }, { name: 'Bob' }, { name: '王' }]
    const index = groupByInitial(rows, groupDisplayName, row => row.name === '王')
    expect(index.map(block => block.letter)).toEqual([PINNED_CONTACTS_SECTION, 'B', 'L', '#'])
  })
})
