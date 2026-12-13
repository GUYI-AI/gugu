// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import type { FileRevision } from '@gugu/core/shared/fileResolver'
import { previewLinkName } from '@/components/chat/composerLinkNamesModel'
import { setLocalePreference } from '@/i18n'
import { chatFileMetadata } from '@/lib/fileMetadataReplica'
import { markdownPlainText } from '@/lib/markdownPlainText'
import { messageById } from '@/lib/messageById'
import { readableTopic } from '@/lib/readableTopic'
import { publishRendererSession } from '@/lib/sessionPublication'
import { chatPreviewText } from '@/lib/systemNoticeText'

const topicId = '6c7be074-39b2-4c3e-95ea-58bda2a7b64e'
const fileId = '6c7be074-39b2-4c3e-95ea-58bda2a7b64f'
const topicLink = 'gugu-chat://' + topicId
const fileLink = 'gugu-file://' + fileId
const fakeOwner = (id: string) => publishRendererSession('SIGNED_IN', { user: { id }, access_token: 'preview-fixture-only' } as Session)
const getStore = vi.fn(() => ({ chats: [], identitiesById: {} }))
const resolve = (owner: string) => (link: Parameters<typeof previewLinkName>[2]) => previewLinkName(owner, getStore, link)
afterEach(() => {
  vi.restoreAllMocks()
  getStore.mockClear()
  publishRendererSession('SIGNED_OUT', null)
  setLocalePreference('zh-CN')
})

it('only reads cached, current-account link names for both list rows, keeping misses and proven absence distinct', () => {
  setLocalePreference('en-US')
  fakeOwner('q666-preview-owner')
  const fetches = [vi.spyOn(readableTopic, 'fetch'), vi.spyOn(messageById, 'fetch'), vi.spyOn(chatFileMetadata, 'fetch')]
  const linkName = resolve('q666-preview-owner')
  expect(markdownPlainText('draft ' + topicLink, { resolveLink: linkName })).toBe('draft Group')
  readableTopic.set([topicId], null)
  expect(markdownPlainText('draft ' + topicLink, { resolveLink: linkName })).toBe('draft Chat unavailable')
  chatFileMetadata.set([fileId], { status: 'pending', sha256: null })
  expect(chatPreviewText({ last_message_preview: 'read ' + fileLink }, null, linkName)).toBe('read File')
  chatFileMetadata.set([fileId], { status: 'ready', revision: { file_name: 'Internal _plan_.md' } as FileRevision })
  expect(chatPreviewText({ last_message_preview: 'read ' + fileLink }, null, linkName)).toBe('read Internal _plan_.md')
  fakeOwner('q666-preview-other-account')
  expect(markdownPlainText('draft ' + fileLink, { resolveLink: linkName })).toBe('draft File')
  expect(chatPreviewText({ last_message_preview: 'read ' + fileLink }, null, resolve('q666-preview-other-account'))).toBe('read File')
  for (const fetch of fetches) expect(fetch).not.toHaveBeenCalled()
})
