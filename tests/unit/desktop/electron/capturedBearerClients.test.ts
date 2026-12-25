import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { egress, type EgressFetchInit } from '@gugu/core/shared/egress'
import { listAgentNameSerialsViaSupabase } from '@gugu/core/cloud/agentIdentityReconcile'
import { unregisterAccountNow } from '../../../../apps/desktop/electron/server/server-unregister-wiring'
import { grantedUnreadBindings } from '@main/core/apps/app-unread-bindings'
import { packageReads, readAccount } from '@main/core/apps/app-files'
import { readChatFolderText } from '@main/core/apps/chat-folder-text'
import { handedFilesAs } from '@main/core/apps/app-program-surface'
import { recordMarketInstall } from '@main/core/apps/market-ranking'
import { createAppCloud } from '@shared/extensions/app-cloud-core'
import { createAppMessages } from '@shared/extensions/app-messages-core'

const OWNER = '11000000-0000-4000-8000-000000000001'
const CHAT = '22000000-0000-4000-8000-000000000002'
const AGENT = '33000000-0000-4000-8000-000000000003'
const FILE = '44000000-0000-4000-8000-000000000004'
const TOKEN = 'fixture.' + Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url') + '.signature'
const FRESH_TOKEN = 'refreshed-fixture'
const binding = { name: 'main', chatId: CHAT, handle: 'binding-one', ownerId: OWNER }
const { clearSession, readAccountToken, fileServiceUrl } = vi.hoisted(() => ({ clearSession: vi.fn(), readAccountToken: vi.fn(),
  fileServiceUrl: vi.fn(() => 'https://files.example.invalid/files') }))

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US', getPath: () => '/tmp' },
  BrowserWindow: {}, dialog: {}, shell: {}, webContents: {}, ipcMain: { handle: vi.fn(), on: vi.fn() },
}))
vi.mock('@main/core/apps/account-token', () => ({
  currentAccountAccessToken: readAccountToken,
  resolveAccountFile: vi.fn(), uploadAccountKeptFile: vi.fn(), publishAccountFile: vi.fn(), forgetAccountFile: vi.fn(),
}))
vi.mock('@main/core/apps/file-sync', () => ({
  fileSync: {}, localFileService: {}, fileServiceUrl,
}))
vi.mock('@main/core/apps/apps-root', () => ({
  appsService: () => ({
    list: () => ({ extensions: [{ manifest: { id: 'reader', contributes: { unreadSource: { binding: 'main' } } } }] }),
    isEnabled: () => true,
    hasCapability: () => true,
    conversationUnreadBinding: () => binding,
  }),
}))
vi.mock('@main/db/client', () => ({ db: {} }))
vi.mock('../../../../apps/desktop/electron/server/server-auth', () => ({
  clearStoredServerSession: clearSession,
  readStoredServerSession: () => ({ accessToken: 'expired-fixture', refreshToken: 'refresh-fixture' }),
}))
vi.mock('../../../../apps/desktop/electron/server/server-login', () => ({
  deviceIdForAccount: async () => 'fixture-device',
}))
vi.mock('@gugu/core/local/agent/agentRuntimeSession', () => ({
  readAgentRuntimeSession: async () => ({ accessToken: TOKEN }),
}))

type RequestSnapshot = { path: string; method: string; schema: string | null; bearer: string | null }
const sent: RequestSnapshot[] = []
const answers: Response[] = []
beforeEach(() => {
  sent.length = 0
  answers.length = 0
  readAccountToken.mockReset().mockResolvedValue(TOKEN)
  clearSession.mockClear()
  fileServiceUrl.mockClear()
  vi.spyOn(egress, 'webSocket').mockImplementation(() => { throw new Error('Unexpected realtime connection') })
  vi.spyOn(egress, 'fetch').mockImplementation(async (input, init?: EgressFetchInit) => {
    const req = new Request(input, init)
    sent.push({
      path: new URL(req.url).pathname,
      method: req.method,
      schema: req.headers.get('content-profile') ?? req.headers.get('accept-profile'),
      bearer: req.headers.get('authorization'),
    })
    const response = answers.shift()
    if (!response) throw new Error('Unexpected request to ' + req.url)
    return response
  })
})
afterEach(() => {
  expect(answers).toHaveLength(0)
  expect(egress.webSocket).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

function expectRequest(endpoint: string, schema: string, method = 'POST', token = TOKEN) {
  const bearer = 'Bearer ' + token
  expect(sent).toContainEqual({ path: '/rest/v1/' + endpoint, method, schema, bearer })
}

it('uses the refreshed token for device removal before revoking the server session', async () => {
  answers.push(Response.json({ access_token: FRESH_TOKEN }), Response.json(null), new Response(null, { status: 204 }))
  const out = vi.fn()
  await unregisterAccountNow(OWNER, out)
  expect(sent.map(({ path }) => path)).toEqual(['/auth/v1/token', '/rest/v1/rpc/remove_device', '/auth/v1/logout'])
  expectRequest('rpc/remove_device', 'identity', 'POST', FRESH_TOKEN)
  expect(clearSession).toHaveBeenCalledOnce()
  expect(out).toHaveBeenCalledExactlyOnceWith('__GUGU_UNREGISTERED__ removed')
})

it('rechecks projected unread bindings in the chat schema with the captured token', async () => {
  answers.push(Response.json([{ chat_id: CHAT }]))
  await expect(grantedUnreadBindings(OWNER)).resolves.toEqual({ reader: binding })
  expectRequest('active_members', 'chat', 'GET')
})

it('reads a publisher from identity and a package message from chat using the account token', async () => {
  answers.push(Response.json([{ id: OWNER, display_name: 'Publisher' }]), Response.json([{ id: FILE }]))
  await expect(readAccount(OWNER)).resolves.toMatchObject({ display_name: 'Publisher' })
  await expect(packageReads.message(FILE, AGENT)).resolves.toMatchObject({ id: FILE })
  expectRequest('users', 'identity', 'GET')
  expectRequest('rpc/messages_by_id_as', 'chat')
})

it('looks up a folder item in the chat schema and preserves the missing-file result', async () => {
  answers.push(Response.json([]))
  await expect(readChatFolderText({ id: FILE })).resolves.toBeNull()
  expectRequest('workspace_items', 'chat', 'GET')
})

// An installation without the document service (no `collab_files`): the function answers the row's text; the client asks
// only the function, so the same read works on both installations.
const DOCUMENT_ROW = { id: FILE, kind: 'document', updated_at: '2026-12-17T08:00:00Z' }
it('reads a document\'s text through the attachments function with the captured token, never the document service', async () => {
  answers.push(Response.json([DOCUMENT_ROW]), Response.json({ status: 'ready', source: 'live-document', live_document: true, item_id: FILE, text: '{"days":[]}' }))
  await expect(readChatFolderText({ id: FILE })).resolves.toEqual({ itemId: FILE, updatedAt: DOCUMENT_ROW.updated_at, text: '{"days":[]}' })
  expect(sent.map(({ path }) => path)).toEqual(['/rest/v1/workspace_items', '/functions/v1/attachments/file-download'])
  expect(sent[1]).toMatchObject({ method: 'POST', bearer: 'Bearer ' + TOKEN })
  expect(fileServiceUrl).not.toHaveBeenCalled()
})

it('says the attachments function refusing a document read as that refusal, never as empty text', async () => {
  answers.push(Response.json([DOCUMENT_ROW]), Response.json({ error: 'denied', message: 'Not a member of this chat' }, { status: 403 }))
  await expect(readChatFolderText({ id: FILE })).rejects.toMatchObject({ name: 'ChatFolderReadError', kind: 'attachments', status: 403,
    message: 'denied: Not a member of this chat' })
  expect(sent.map(({ path }) => path)).toEqual(['/rest/v1/workspace_items', '/functions/v1/attachments/file-download'])
})

it('says a document deleted since it was listed as not there: the function answers 200 with gone', async () => {
  answers.push(Response.json([DOCUMENT_ROW]), Response.json({ status: 'gone' }))
  await expect(readChatFolderText({ id: FILE })).rejects.toMatchObject({ name: 'ChatFolderReadError', kind: 'attachments', status: 404,
    message: 'file-download answered gone' })
})

it('reads a file handed to an app program using the captured token and chat schema', async () => {
  answers.push(Response.json([{ chat_id: CHAT }]))
  await expect(handedFilesAs(AGENT, [FILE])).resolves.toEqual([{ itemId: FILE, chatId: CHAT, agentUserId: AGENT }])
  expectRequest('rpc/workspace_get_as', 'chat')
})

it('records the market install in chat and still rejects a signed-out request before transport', async () => {
  answers.push(Response.json(null))
  await recordMarketInstall('fixture-app')
  expectRequest('rpc/record_market_install', 'chat')
  readAccountToken.mockResolvedValue(null)
  await expect(recordMarketInstall('fixture-app')).rejects.toThrow('Not signed in')
  expect(sent).toHaveLength(1)
})

it('reads App messages in chat using the captured token', async () => {
  answers.push(Response.json([]))
  const messages = createAppMessages({ account: async () => ({ token: TOKEN }) })
  await expect(messages.history({ chat: CHAT }, { asAgent: AGENT })).resolves.toEqual({ messages: [], next: null })
  expectRequest('rpc/message_history_as', 'chat')
})

it('uses a public HTTP read for App cloud data and the host channel for watching', async () => {
  answers.push(Response.json({ result: 'kept' }))
  const stop = vi.fn()
  const channel = vi.fn(() => stop)
  const cloud = createAppCloud({ account: async () => ({ token: TOKEN }), channel })
  const app = { id: 'fixture-app', origin: 'market' as const }
  await expect(cloud.read(app, 'fixture_app_items')).resolves.toEqual({ result: 'kept' })
  expectRequest('rpc/fixture_app_items', 'public', 'GET')
  expect(cloud.watch(app, 'gugu:fixture-app:items', 'updated', vi.fn())).toBe(stop)
  expect(channel).toHaveBeenCalledExactlyOnceWith('gugu:fixture-app:items', 'updated', expect.any(Function), expect.any(Function))
  expect(sent).toHaveLength(1)
})

it('keeps the identity scope of agent name serials', async () => {
  answers.push(Response.json([{ base: 'Codex', high_water: 6 }]))
  await expect(listAgentNameSerialsViaSupabase({ accessToken: TOKEN })).resolves.toEqual(new Map([['Codex', 6]]))
  expectRequest('agent_name_serials', 'identity', 'GET')
})
