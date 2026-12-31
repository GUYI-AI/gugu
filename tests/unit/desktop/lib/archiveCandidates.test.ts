import { expect, it } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { DeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { archiveCandidates } from '@/lib/usage/archiveCandidates'

const now = Date.parse('2032-06-15T00:00:00Z')
const before = (days: number) => now - days * 86_400_000
const session = (id: string, days: number | null, status = 'idle'): DeviceSessions['sessions'][number] => ({
  agent: { userId: id }, status: { status, detail: null }, lastInteractedAt: days == null ? null : new Date(before(days)).toISOString(),
  runtime: 'acp', harness: 'demo', projectId: 'project', conversationId: id, title: id, agentStatus: null, supported: true,
})
const agent = (id: string, owner = 'self'): ContactUser => ({
  id, owner_user_id: owner, display_name: id, type: 'agent', avatar: null,
})

it('uses the latest confirmed activity and never suggests bulk archive from incomplete or unowned records', () => {
  const mine = ['older', 'recent', 'active', 'missing', 'never', 'stale', 'edge', 'waiting', 'duplicate']
  const contacts = [...mine.map(id => agent(id)), agent('archived'), agent('other', 'another'), { ...agent('gone'), removed_at: 'yesterday' }]
  const ids = new Set([...mine, 'gone', 'other'])
  const source: DeviceSessions = { cached: false, connected: true, error: null, loading: false, projects: [], sessions: [
    session('older', 43), session('recent', 48), session('active', 47, 'working'), session('never', null),
    session('edge', 30), session('waiting', 46, 'needs_user'), session('duplicate', 52), session('duplicate', 32),
  ] }
  const rows = archiveCandidates(contacts, 'self', ids, {
    online: source, stale: { ...source, cached: true, sessions: [session('stale', 49)] },
  }, new Map([['recent', before(3)]]), now)
  expect(rows.map(row => row.id).sort()).toEqual([...mine].sort())
  expect(rows.filter(row => row.days !== null).map(({ id, days }) => [id, days]))
    .toEqual([['older', 43], ['duplicate', 32], ['edge', 30], ['recent', 3]])
})
