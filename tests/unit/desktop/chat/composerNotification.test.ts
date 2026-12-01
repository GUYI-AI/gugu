import { describe, expect, it } from 'vitest'
import { composerNotification } from '../../../../apps/desktop/src/components/chat/composerNotificationModel'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'

const agents: GroupAgentItem[] = ['active', 'passive', 'removed'].map((id, i) => ({ id, type: 'agent', role: 'member',
  account_status: i === 2 ? 'removed' : 'active', listen_mode: i === 1 ? 'passive' : 'active', client: null, model_source: null,
  tools: [], permission_scope: null, current_task_id: null, current_task_title: null, last_action: null, last_active_at: null }))
const members = [...agents.map(agent => ({ id: agent.id, name: agent.id, type: 'agent' as const })),
  { id: 'human', name: 'Human', type: 'human' as const }, { id: 'self', name: 'Self', type: 'human' as const }]
const rules = { creatorId: 'self', levels: Object.fromEntries(members.map(member => [member.id, 'all' as const])) }
const base = { rules, text: 'hello', agents, members, recipientIds: [], directed: false, mentionsOnly: false, currentUserId: 'self' }

describe('composer notification projection', () => {
  it('shows active agents only without an address, including agents whose runtime is offline', () => {
    expect(composerNotification(base)?.recipients.map(member => member.id)).toEqual(['active'])
  })
  it('does not turn an unread roster or an empty draft into a zero-recipient conclusion', () => {
    expect(composerNotification({ ...base, agents: null })).toBeNull()
    expect(composerNotification({ ...base, text: '   ' })).toBeNull()
    expect(composerNotification({ ...base, agents: [] })).toBeNull()
  })
  it('keeps a passive agent explicitly named, and excludes removed agents', () => {
    const value = composerNotification({ ...base, recipientIds: ['passive', 'removed'], directed: true, mentionsOnly: true })
    expect(value?.kind).toBe('mentions')
    expect(value?.recipients.map(member => member.id)).toEqual(['passive'])
  })
  it('combines a human @ and reply author, without the sender or duplicate recipients', () => {
    const value = composerNotification({ ...base, recipientIds: ['human', 'passive', 'self', 'passive'], directed: true })
    expect(value?.kind).toBe('directed')
    expect(value?.recipients.map(member => member.id)).toEqual(['passive', 'human'])
  })
  it('does not wake all active agents for a directed self-reply', () => {
    expect(composerNotification({ ...base, recipientIds: ['self'], directed: true })?.kind).toBe('passive')
  })
  it('shows everyone without pretending that an avatar stack can represent all people', () => {
    expect(composerNotification({ ...base, recipientIds: ['*'], directed: true })).toMatchObject({ kind: 'everyone', everyoneAccepted: true })
  })
  it('can show a source-line agent mentioned into a topic, before it has a row or a roster seat there', () => {
    // A topic's rules hold only the topic's own rows; the @ joins the source-line member at the column default.
    const topic = { creatorId: 'self', levels: {}, joinOnMention: ['source-agent'] }
    expect(composerNotification({ ...base, agents: [], members: [{ id: 'source-agent', name: 'Source', type: 'agent' }],
      rules: topic, recipientIds: ['source-agent'], directed: true, mentionsOnly: true })?.recipients.map(member => member.id)).toEqual(['source-agent'])
  })
  it('does not count an unnamed source-line member of a topic as a listener', () => {
    const topic = { creatorId: 'self', levels: { active: 'all' as const }, joinOnMention: ['passive'] }
    expect(composerNotification({ ...base, rules: topic, agents: agents.slice(0, 1) })?.recipients.map(member => member.id)).toEqual(['active'])
  })
  it('does not notify a muted agent, even when explicitly addressed or when the sender is creator', () => {
    const muted = { ...rules, levels: { ...rules.levels, passive: 'none' as const } }
    expect(composerNotification({ ...base, rules: muted, recipientIds: ['passive'], directed: true })?.recipients).toEqual([])
  })
  it('notifies important-only active listeners only for creator messages or explicit addressing', () => {
    const important = { creatorId: 'someone-else', levels: { ...rules.levels, active: 'important' as const } }
    expect(composerNotification({ ...base, rules: important })?.recipients).toEqual([])
    expect(composerNotification({ ...base, rules: important, recipientIds: ['active'], directed: true })?.recipients.map(member => member.id)).toEqual(['active'])
    expect(composerNotification({ ...base, rules: { ...important, creatorId: 'self' } })?.recipients.map(member => member.id)).toEqual(['active'])
  })
  it('does not treat @all as an explicit name for an important-only member', () => {
    const important = { creatorId: 'someone-else', levels: { ...rules.levels, active: 'important' as const } }
    const value = composerNotification({ ...base, rules: important, recipientIds: ['*'], directed: true })
    expect(value?.everyoneAccepted).toBe(false)
    expect(value?.recipients.map(member => member.id)).not.toContain('active')
  })
  it('keeps a partial or unread notification rule set unknown', () => {
    expect(composerNotification({ ...base, rules: null })).toBeNull()
    expect(composerNotification({ ...base, rules: { creatorId: 'self', levels: {} } })).toBeNull()
  })

})
