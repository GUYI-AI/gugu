// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('@gugu/core/cloud/attachmentsApi', async original => ({ ...await original<object>(), attachmentRequest: request }))
vi.mock('@/lib/sessionPublication', async original => ({
  ...await original<object>(),
  getRendererSession: () => ({ access_token: 'token', user: { id: 'member' } }),
  getRendererAccessToken: () => 'token',
  observeRendererSession: () => () => {},
}))

import { tellFileSaved } from '@/lib/files/fileAccess'
import { installInteractionPolicy, type InteractionPolicy } from '@/lib/interactionPolicy'

const member = { accountId: 'member', actorId: 'member' }
let uninstall = () => {}
afterEach(() => { uninstall(); request.mockClear() })
const policy = (recordsSaves?: true): InteractionPolicy => ({ accountId: 'member', preview: 'full', compactAttribution: false,
  exportRoster: '', exportGroup: () => {}, messageActions: () => ({}), ...(recordsSaves ? { recordsSaves } : {}) })

it('asks nothing of an account no organization records', async () => {
  tellFileSaved({ item_id: 'file' }, member)
  uninstall = installInteractionPolicy(policy())
  tellFileSaved({ item_id: 'file' }, member)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(request).not.toHaveBeenCalled()
})

it('says one save with one download request', async () => {
  uninstall = installInteractionPolicy(policy(true))
  tellFileSaved({ message_id: 'message' }, member)
  await vi.waitFor(() => expect(request).toHaveBeenCalled())
  expect(request.mock.calls).toEqual([[expect.anything(), 'file-download',
    { ref: { message_id: 'message' }, as: 'member', request_id: expect.any(String), save: true }]])
})

it('says nothing for a reader who is no longer signed in here', async () => {
  uninstall = installInteractionPolicy(policy(true))
  tellFileSaved({ item_id: 'file' }, { accountId: 'gone', actorId: 'gone' })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(request).not.toHaveBeenCalled()
})
