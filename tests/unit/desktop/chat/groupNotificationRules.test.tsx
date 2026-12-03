// @vitest-environment jsdom
import { createClient } from '@supabase/supabase-js'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { followRendererSession, queryClient } from '@/lib/replica'
import { useGroupNotificationRules } from '@/components/chat/groupNotificationRules'
import { createReactHarness } from '../../../support/testHarness'

const read = vi.hoisted(() => vi.fn<(table: string, id: string) => Promise<unknown>>())
vi.mock('@/lib/supabase', async original => ({
  ...await original<typeof import('@/lib/supabase')>(),
  chatDb: {
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, id: string) => table === 'chats' ? { single: () => read(table, id) } : read(table, id),
      }),
    }),
  },
}))

function Rules({ id }: { id: string }) {
  const { rules } = useGroupNotificationRules(id)
  return <output>{rules ? JSON.stringify(rules) : ''}</output>
}

it.each([
  { kind: 'topic', joinedOnMention: ['source-only'] },
  { kind: 'group', joinedOnMention: [] },
])('uses the existing rows for a $kind', async ({ kind, joinedOnMention }) => {
  read.mockReset().mockImplementation(async (table, id) => ({
    error: null,
    data: table === 'chats' ? { creator_user_id: 'creator', kind, source_chat_id: 'source' }
      : id === 'source' ? [{ user_id: 'muted' }, { user_id: 'source-only' }]
      : [{ user_id: 'muted', notification_level: 'none' }],
  }))
  followRendererSession('SIGNED_IN', 'notification-owner')
  const harness = createReactHarness()
  try {
    await harness.render(<Rules id={kind} />)
    await act(async () => { await vi.waitFor(() => expect(harness.container.textContent).toBe(JSON.stringify({
      creatorId: 'creator', levels: { muted: 'none' }, joinOnMention: joinedOnMention,
    }))) })
    expect(read.mock.calls).toEqual([
      ['chat_members', kind], ['chats', kind], ...(kind === 'topic' ? [['chat_members', 'source']] : []),
    ])
  } finally {
    harness.cleanup()
    followRendererSession('SIGNED_OUT', null)
  }
})

it.each([
  { list: 'source', levels: { muted: 'none' }, joinOnMention: [] },
  { list: 'members', levels: {}, joinOnMention: ['source-only'] },
])('keeps the topic rules when the $list query returns a null JSON body', async ({ list, levels, joinOnMention }) => {
  const fetchList = vi.fn(async () => new Response('null', { headers: { 'Content-Type': 'application/json' } }))
  const supabase = createClient('https://fixture.invalid', 'mock-public-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchList },
  })
  const topic = `topic-null-${list}`
  read.mockReset().mockImplementation(async (table, id) => {
    if (table === 'chat_members' && id === (list === 'source' ? 'source' : topic)) {
      return await supabase.schema('chat').from('chat_members')
        .select(list === 'source' ? 'user_id' : 'user_id,notification_level').eq('chat_id', id)
    }
    const data = table === 'chats' ? { creator_user_id: 'creator', kind: 'topic', source_chat_id: 'source' }
      : id === 'source' ? [{ user_id: 'source-only' }] : [{ user_id: 'muted', notification_level: 'none' }]
    return { error: null, data }
  })
  followRendererSession('SIGNED_IN', 'notification-owner')
  const harness = createReactHarness()
  try {
    await harness.render(<Rules id={topic} />)
    await act(async () => { await vi.waitFor(() => expect(harness.container.textContent).toBe(JSON.stringify({
      creatorId: 'creator', levels, joinOnMention,
    }))) })
    expect(fetchList).toHaveBeenCalledTimes(1)
  } finally {
    harness.cleanup()
    followRendererSession('SIGNED_OUT', null)
  }
})

it('reports unavailable notification scope when the chat row has a null JSON body', async () => {
  const fetchChat = vi.fn(async () => new Response('null', { headers: { 'Content-Type': 'application/json' } }))
  const supabase = createClient('https://fixture.invalid', 'mock-public-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchChat },
  })
  const owner = 'notification-owner'
  const chatId = 'missing-chat-row'
  read.mockReset().mockImplementation(async table => table === 'chats'
    ? await supabase.schema('chat').from('chats').select('creator_user_id,kind,source_chat_id').eq('id', chatId).single()
    : { error: null, data: [] })
  followRendererSession('SIGNED_IN', owner)
  try {
    await expect(queryClient.fetchQuery({ queryKey: ['groupNotificationRules', owner, chatId] }))
      .rejects.toThrow('Chat notification scope is unavailable')
    expect(fetchChat).toHaveBeenCalledOnce()
  } finally {
    followRendererSession('SIGNED_OUT', null)
  }
})
