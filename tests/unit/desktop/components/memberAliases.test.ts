import { describe, expect, it } from 'vitest'
import { memberShownName, toIdentityProfile, withMyAliases } from '@/components/memberProfileModels'
import { cachedMentionRender } from '@/lib/people/mentionRenderModel'

const person = { id: 'person', type: 'human' as const, display_name: 'Alice', avatar: null, owner_user_id: null, created_at: null, gugu_number: null }
const agent = { ...person, id: 'agent', type: 'agent' as const, display_name: 'Worker', owner_user_id: 'person' }
const aliases = { person: 'Pilot' }

describe('my aliases in a group', () => {
  it('draws the alias and keeps the person\'s own name for what is sent', () => {
    const profile = withMyAliases(toIdentityProfile(person), aliases)
    expect([memberShownName(profile), profile.displayName]).toEqual(['Pilot', 'Alice'])
    const owned = withMyAliases(toIdentityProfile(agent, 'member', 'group', undefined, undefined, 'Alice'), aliases)
    expect([owned.ownerAlias, owned.ownerDisplayName]).toEqual(['Pilot', 'Alice'])
  })

  it('is back to their own name once the alias is cleared', () => {
    expect(memberShownName(withMyAliases(toIdentityProfile(person), { person: null }))).toBe('Alice')
  })

  it('leaves the @ a message wrote as it is, and names by the alias only the badge for an @ the body does not show', () => {
    const opts = { nameOf: () => 'Alice', aliasOf: () => 'Pilot', locale: 'en-US' }
    const written = cachedMentionRender('@Alice hello', ['person'], opts)
    expect(written.content).toContain('[@Alice]')
    expect(written.content).not.toContain('Pilot')
    expect(written.fallbackLabels).toEqual([])
    expect(cachedMentionRender('hello', ['person'], opts).fallbackLabels).toEqual(['Pilot'])
  })
})
