import { resolve } from 'node:path'
import { expect, test, type Page } from 'playwright/test'

const DB_NAME = 'gugu.localSync.v1'
// #3967: the legacy database is copied into this one, then deleted once the copy reads back identical.
const CURRENT_DB_NAME = 'gugu.localSync.v2'
const CURRENT_SCHEMA_VERSION = 6
const CURRENT_STORES = ['account_epochs', 'account_reclaim', 'chat', 'identity', 'migration', 'outbox', 'profile', 'retired_accounts', 'roster']
// Same Vite origin and real IndexedDB/modules, without booting the unrelated renderer for every row shape.
const FIXTURE_PAGE = '/@fs/' + resolve('tests/fixtures/local-im-repository.html').replaceAll('\\', '/').replace(/^\//, '')
// The list's conversation model is in the core package (shared with the account processes): served from outside the app's src.
const CONVERSATION_MODULE = '/@fs/' + resolve('packages/core/src/shared/chat-list/conversation.ts').replaceAll('\\', '/').replace(/^\//, '')

function messageValue(overrides: Record<string, unknown> = {}) {
  return {
    id: 'message-1',
    chat_id: 'chat-1',
    sender_user_id: 'account-a',
    to_user_ids: null,
    sender_name: 'Account A',
    sender_avatar: null,
    seq: 1,
    content: 'hello',
    content_type: 'text',
    reply_to_message_id: null,
    retracted_at: null,
    created_at: '2026-08-09T00:00:00.000Z',
    reactions: [],
    is_mine: true,
    delivered: true,
    delivery_status: null,
    thread_root_id: null,
    ...overrides,
  }
}

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
  await page.goto(FIXTURE_PAGE)
  await page.evaluate((url) => { (globalThis as { __conversationModule?: string }).__conversationModule = url }, CONVERSATION_MODULE)
  await expect(page).toHaveTitle('Local IM repository fixture')
  await page.evaluate(async (names) => {
    localStorage.clear()
    for (const name of names) await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error(`delete blocked: ${name}`))
    })
  }, [DB_NAME, CURRENT_DB_NAME])
})

test('real repository API commits, selects, subscribes, hands an older build\'s queued send over, and isolates account reset', async ({ page }) => {
  const result = await page.evaluate(async (message) => {
    const moduleUrl = '/src/lib/imRepository.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    const outbox = {
      clientMessageId: 'message-1',
      chatId: 'chat-1',
      senderUserId: 'account-a',
      payload: {
        content: 'hello',
        contentType: 'text',
        toUserIds: null,
        replyToMessageId: null,
        threadRootId: null,
        isThreadRoot: false,
        isWhisper: false,
      },
      state: 'pending',
      attempts: 0,
      lastError: null,
      enqueuedAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
    }
    const conversationUrl = (globalThis as { __conversationModule?: string }).__conversationModule!
    const { emptyConversation } = await import(/* @vite-ignore */ conversationUrl)
    const repositoryA = await repositoryModule.openImRepository('account-a')
    const notifications: number[] = []
    const chats = (snapshot: { chat: unknown[] }) => snapshot.chat
    repositoryA.subscribe(chats, (rows: unknown[]) => notifications.push(rows.length))
    await repositoryA.transaction((transaction: Record<string, (...args: unknown[]) => void>) => {
      // A full read of a person: the identity cell and the profile cell.
      transaction.putIdentity({
        id: 'identity-1', type: 'human', display_name: 'One', avatar: null,
        gugu_number: null, bio: null, owner_user_id: null, agent_public: null,
        desired_status: null, device_id: null, category: null, is_official: null,
        local_path: null, created_at: null, updated_at: '2026-08-09T00:00:00.000Z',
      })
      transaction.putChat(emptyConversation('chat-1'), 'A')
      transaction.putRoster({ chat_id: 'chat-1', v: 1, seats: [] })
    })
    const committedCounts = Object.fromEntries(
      Object.entries(repositoryA.snapshot()).map(([store, rows]) => [store, (rows as unknown[]).length]),
    )
    repositoryA.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // An older build queued this send in the IM cache; the repository no longer writes there, only hands it over.
    const localSyncDbUrl = '/src/lib/localSyncDb.ts'
    const legacyDb = await (await import(/* @vite-ignore */ localSyncDbUrl)).openLocalSyncDb()
    await legacyDb.commit([{ type: 'put', store: 'outbox', value: { accountId: 'account-a', id: outbox.clientMessageId, value: outbox } }])
    legacyDb.close()

    const recoveredA = await repositoryModule.openImRepository('account-a')
    const taken: Array<{ clientMessageId: string }> = []
    await repositoryModule.takeLegacyOutboxRecords(recoveredA, async (row: { clientMessageId: string }) => { taken.push(row) })
    const recoveredOutbox = taken.map(row => row.clientMessageId)
    await repositoryModule.confirmSentMessage(recoveredA, taken[0], message)
    const afterAck = {
      outbox: repositoryModule.imSelectors.outbox(recoveredA.snapshot()).length,
    }
    const resetNotifications: number[] = []
    recoveredA.subscribe(chats, (rows: unknown[]) => resetNotifications.push(rows.length))

    const repositoryB = await repositoryModule.openImRepository('account-b')
    await repositoryB.transaction((transaction: Record<string, (...args: unknown[]) => void>) => {
      transaction.putChat(emptyConversation('chat-1'), 'B')
    })
    await recoveredA.reset()
    const isolated = {
      accountAChats: recoveredA.snapshot().chat.length,
      accountBChatAlias: repositoryB.snapshot().chat[0]?.alias,
    }
    recoveredA.close()
    repositoryB.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { notifications, committedCounts, recoveredOutbox, afterAck, resetNotifications, isolated }
  }, messageValue())

  expect(result.notifications).toEqual([0, 1])
  expect(result.committedCounts).toEqual({ identity: 1, profile: 1, chat: 1, roster: 1, outbox: 0 })
  expect(result.recoveredOutbox).toEqual(['message-1'])
  expect(result.afterAck).toEqual({ outbox: 0 })
  expect(result.resetNotifications).toEqual([1, 0])
  expect(result.isolated).toEqual({ accountAChats: 0, accountBChatAlias: 'B' })
})

test.afterEach(async ({ page }) => {
  await page.evaluate(async (name) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error(`delete blocked: ${name}`))
    })
  }, DB_NAME)
})

test('v2 upgrade atomically normalizes account rows and removes every legacy store', async ({ page }) => {
  await seedVersionTwo(page, 'valid')

  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/lib/localSyncDb.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    const adapter = await repositoryModule.openLocalSyncDb()
    const accountA = await adapter.loadAccount('account-a')
    const accountB = await adapter.loadAccount('account-b')
    adapter.close()
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const stores = Array.from(database.objectStoreNames)
    const version = database.version
    const transaction = database.transaction(stores, 'readonly')
    const schema = Object.fromEntries(stores.map((name) => {
      const store = transaction.objectStore(name)
      return [name, {
        keyPath: Array.isArray(store.keyPath) ? Array.from(store.keyPath) : store.keyPath,
        indexes: Array.from(store.indexNames).sort(),
      }]
    }))
    const migration = await new Promise((resolve, reject) => {
      const request = database.transaction('migration', 'readonly').objectStore('migration').get('legacy')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    database.close()
    return {
      version,
      stores, schema, migration,
      databases: (await indexedDB.databases()).map((entry) => entry.name).sort(),
      accountA: Object.fromEntries(Object.entries(accountA).map(([store, rows]) => [store, (rows as unknown[]).length])),
      accountB: Object.fromEntries(Object.entries(accountB).map(([store, rows]) => [store, (rows as unknown[]).length])),
    }
  })

  // The message store rebuilds legacy windows; local IM never carries them. V6 adds account epoch and reclaim metadata.
  expect(result.version).toBe(CURRENT_SCHEMA_VERSION)
  expect(result.stores.sort()).toEqual(CURRENT_STORES)
  // #3967: the copy verified, so the legacy database is gone.
  expect(result.migration).toEqual({ key: 'legacy', state: 'done' })
  expect(result.databases).not.toContain(DB_NAME)
  // Who people are and the unsent messages are kept; a chat row is taken over only in an older build's list shape (these
  // are not), and the list read brings it back. Memberships, views and cursors are no store of this schema.
  expect(result.accountA).toEqual({ chat: 0, identity: 2, outbox: 1, profile: 0, roster: 0 })
  expect(result.accountB).toMatchObject({ outbox: 1 })
  expect(result.schema).toEqual({
    account_epochs: { keyPath: null, indexes: [] },
    account_reclaim: { keyPath: 'accountId', indexes: [] },
    chat: { keyPath: ['accountId', 'id'], indexes: [] },
    identity: { keyPath: ['accountId', 'id'], indexes: [] },
    migration: { keyPath: 'key', indexes: [] },
    outbox: { keyPath: ['accountId', 'id'], indexes: [] },
    profile: { keyPath: ['accountId', 'id'], indexes: [] },
    retired_accounts: { keyPath: 'accountId', indexes: [] },
    roster: { keyPath: ['accountId', 'id'], indexes: [] },
  })
})

test('published v1 upgrades every legacy row directly into the current database', async ({ page }) => {
  await seedVersionOne(page)

  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/lib/localSyncDb.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    let error = ''
    let counts: Record<string, number> = {}
    try {
      const adapter = await repositoryModule.openLocalSyncDb()
      const rows = await adapter.loadAccount('account-a')
      counts = Object.fromEntries(Object.entries(rows).map(([store, values]) => [store, (values as unknown[]).length]))
      adapter.close()
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const version = database.version
    const stores = Array.from(database.objectStoreNames)
    database.close()
    return { error, counts, version, stores }
  })

  expect(result.error).toBe('')
  expect(result.version).toBe(CURRENT_SCHEMA_VERSION)
  expect(result.stores.sort()).toEqual(CURRENT_STORES)
  expect(result.counts).toEqual({ chat: 0, identity: 2, outbox: 0, profile: 0, roster: 0 })
})

// #7290 v3 → v4:老客户端存下的消息行没有指向字节的列 ⇒ 消息窗口和从它推出来的(stream、view、sync_state 游标)丢掉重取。
// 当前库保留身份与发件箱；会话行只接手旧列表形状（这里的不是）。成员、在线、视图和消息游标不再是本库的表。
test('v3 upgrades into the current database by dropping the cached message tables and its cursors, keeping the rest', async ({ page }) => {
  await page.evaluate(async (name) => {
    const keyPaths: Record<string, string[]> = {
      identity: ['accountId', 'id'], chat: ['accountId', 'id'], membership: ['accountId', 'chatId', 'identityId'],
      message: ['accountId', 'id'], stream: ['accountId', 'id'], presence: ['accountId', 'identityId'],
      outbox: ['accountId', 'id'], view: ['accountId', 'key'], sync_state: ['accountId', 'key'],
    }
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 3)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        for (const [storeName, keyPath] of Object.entries(keyPaths)) {
          const store = request.result.createObjectStore(storeName, { keyPath })
          store.createIndex('accountId', 'accountId')
          if (storeName === 'message') {
            store.createIndex('accountChatSeq', ['accountId', 'chatId', 'seq'])
            store.createIndex('accountStreamSeq', ['accountId', 'streamId', 'seq'])
          }
          if (storeName === 'membership') store.createIndex('accountChat', ['accountId', 'chatId'])
        }
      }
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction(Object.keys(keyPaths), 'readwrite')
        for (const [storeName, keyPath] of Object.entries(keyPaths)) {
          transaction.objectStore(storeName).put(Object.fromEntries(keyPath.map((key) => [key, key === 'accountId' ? 'account-a' : `${storeName}-1`])))
        }
        transaction.oncomplete = () => { database.close(); resolve() }
        transaction.onerror = () => reject(transaction.error)
      }
    })
  }, DB_NAME)

  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/lib/localSyncDb.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    const adapter = await repositoryModule.openLocalSyncDb()
    adapter.close()
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const stores = Array.from(database.objectStoreNames)
    const transaction = database.transaction(stores, 'readonly')
    const counts = Object.fromEntries(await Promise.all(stores.map((store) => new Promise<[string, number]>((resolve, reject) => {
      const request = transaction.objectStore(store).count()
      request.onsuccess = () => resolve([store, request.result])
      request.onerror = () => reject(request.error)
    }))))
    const version = database.version
    database.close()
    return { version, counts }
  })

  expect(result.version).toBe(CURRENT_SCHEMA_VERSION)
  expect(result.counts).toEqual({ account_epochs: 0, account_reclaim: 0, chat: 0, identity: 1, migration: 1, outbox: 1, profile: 0, retired_accounts: 0, roster: 0 })
})

// The previous database is asked for its own version by opening it without one (no list of databases): on a fresh
// profile that open is aborted, so none is made.
test('a fresh profile opens the current database and makes no previous one', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/lib/localSyncDb.ts'
    const { openLocalSyncDb } = await import(/* @vite-ignore */ moduleUrl)
    const adapter = await openLocalSyncDb()
    adapter.close()
    return (await indexedDB.databases()).map((entry) => entry.name).sort()
  })
  expect(result).toEqual([CURRENT_DB_NAME])
})

// One stored at v7 kept serving after a copy that did not verify: opened at v6 it would refuse (VersionError).
for (const version of [6, 7] as const) {
  test(`a previous database stored at v${version} is opened at its own version and copied whole`, async ({ page }) => {
    await page.evaluate(async ({ name, version }) => {
      const stores = version === 7 ? ['identity', 'profile', 'chat', 'roster', 'outbox'] : ['identity', 'chat', 'outbox']
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, version)
        request.onerror = () => reject(request.error)
        request.onupgradeneeded = () => {
          for (const store of stores) request.result.createObjectStore(store, { keyPath: ['accountId', 'id'] }).createIndex('accountId', 'accountId')
          request.result.createObjectStore('retired_accounts', { keyPath: 'accountId' })
        }
        request.onsuccess = () => {
          const database = request.result
          const transaction = database.transaction(['identity', 'outbox'], 'readwrite')
          transaction.objectStore('identity').put({ accountId: 'account-a', id: 'kept', value: {
            id: 'kept', type: 'human', display_name: 'Kept', avatar: null, gugu_number: null, owner_user_id: null, created_at: null,
          } })
          transaction.objectStore('outbox').put({ accountId: 'account-a', id: 'unsent', value: {
            clientMessageId: 'unsent', chatId: 'chat-1', senderUserId: 'account-a',
            payload: { content: 'keep', contentType: 'text', toUserIds: null, replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
            state: 'pending', attempts: 0, lastError: null, enqueuedAt: '2026-08-09T00:00:00.000Z', updatedAt: '2026-08-09T00:00:00.000Z',
          } })
          transaction.oncomplete = () => { database.close(); resolve() }
          transaction.onerror = () => reject(transaction.error)
        }
      })
    }, { name: DB_NAME, version })
    const result = await page.evaluate(async () => {
      const moduleUrl = '/src/lib/localSyncDb.ts'
      const { openLocalSyncDb } = await import(/* @vite-ignore */ moduleUrl)
      let error = ''
      let counts: Record<string, number> = {}
      try {
        const adapter = await openLocalSyncDb()
        counts = Object.fromEntries(Object.entries(await adapter.loadAccount('account-a')).map(([store, rows]) => [store, (rows as unknown[]).length]))
        adapter.close()
      } catch (caught) {
        error = caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught)
      }
      return { error, counts, databases: (await indexedDB.databases()).map((entry) => entry.name).sort() }
    })
    expect(result.error).toBe('')
    expect(result.counts).toEqual({ identity: 1, profile: 0, chat: 0, roster: 0, outbox: 1 })
    // The copy verified: the previous database is gone.
    expect(result.databases).toEqual([CURRENT_DB_NAME])
  })
}

for (const version of [1, 2] as const) {
  // A legacy window is a cache: whatever its bounds say, it is dropped, never validated into a failed upgrade.
  for (const maxSeq of [0, 99]) test(`published v${version} empty window (max seq ${maxSeq}) upgrades into the current database without it`, async ({ page }) => {
    await seedEmptyLegacy(page, version, maxSeq)
    const result = await openLegacyUpgrade(page)
    expect(result).toMatchObject({ error: '', version: CURRENT_SCHEMA_VERSION })
  })
}

test('a confirmed send lands in the message store, main and thread streams apart, and survives reopening', async ({ page }) => {
  const result = await page.evaluate(async ({ mainOne, mainTwo, thread }) => {
    const repositoryUrl = '/src/lib/imRepository.ts'
    const ingestUrl = '/src/lib/messageIngest.ts'
    const repositoryModule = await import(/* @vite-ignore */ repositoryUrl)
    const ingestModule = await import(/* @vite-ignore */ ingestUrl)
    const outboxFor = (message: Record<string, unknown>) => ({
      clientMessageId: message.id, chatId: 'chat-1', senderUserId: 'account-a',
      payload: { content: message.content, contentType: 'text', toUserIds: null, replyToMessageId: null,
        threadRootId: message.thread_root_id, isThreadRoot: false, isWhisper: false },
      state: 'pending', attempts: 0, lastError: null,
      enqueuedAt: '2026-08-09T00:00:00.000Z', updatedAt: '2026-08-09T00:00:00.000Z',
    })
    const ids = async (threadRootId: string | null) => (await ingestModule.readMessagePage('account-a',
      { chatId: 'chat-1', threadRootId, limit: 10 })).rows.map((row: { id: string }) => row.id)
    const repository = await repositoryModule.openImRepository('account-a')
    await ingestModule.ingestMessages('account-a', { writes: [{ type: 'put', message: mainOne }] })
    for (const message of [mainTwo, thread]) {
      await repositoryModule.confirmSentMessage(repository, repositoryModule.outboxMessagePosition(repository, outboxFor(message)), message)
    }
    repository.close()
    const reopened = await repositoryModule.openImRepository('account-a')
    const result = { main: await ids(null), thread: await ids('root-1'), outbox: repositoryModule.imSelectors.outbox(reopened.snapshot()).length }
    reopened.close()
    return result
  }, {
    mainOne: messageValue({ id: 'main-1', seq: 1 }),
    mainTwo: messageValue({ id: 'main-2', seq: 2 }),
    thread: messageValue({ id: 'thread-3', seq: 3, thread_root_id: 'root-1' }),
  })

  expect(result).toEqual({ main: ['main-1', 'main-2'], thread: ['thread-3'], outbox: 0 })
})

test('a malformed v1 message window is dropped with the legacy cache, not carried or validated', async ({ page }) => {
  await seedVersionOne(page, 'envelope-mismatch')
  const result = await openLegacyUpgrade(page)
  expect(result).toMatchObject({ error: '', version: CURRENT_SCHEMA_VERSION })
})

test('a synchronous DataCloneError aborts earlier requests in the same real IDB transaction', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/lib/imRepository.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    const conversationUrl = (globalThis as { __conversationModule?: string }).__conversationModule!
    const { emptyConversation } = await import(/* @vite-ignore */ conversationUrl)
    const repository = await repositoryModule.openImRepository('account-a')
    const notifications: number[] = []
    repository.subscribe((snapshot: { chat: unknown[] }) => snapshot.chat, (rows: unknown[]) => notifications.push(rows.length))
    let error = ''
    try {
      await repository.transaction((transaction: Record<string, (...args: unknown[]) => void>) => {
        transaction.putChat(emptyConversation('first-valid'), null)
        transaction.putRoster({ chat_id: 'second-uncloneable', v: 1, seats: [], callback: () => undefined })
      })
    } catch (caught) {
      error = caught instanceof Error ? `${caught.name}:${caught.message}` : String(caught)
    }
    repository.close()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const reopened = await repositoryModule.openImRepository('account-a')
    const counts = Object.fromEntries(
      Object.entries(reopened.snapshot()).map(([store, rows]) => [store, (rows as unknown[]).length]),
    )
    reopened.close()
    return { error, notifications, counts }
  })

  expect(result.error).toContain('DataCloneError')
  expect(result.notifications).toEqual([0])
  expect(Object.values(result.counts)).toEqual([0, 0, 0, 0, 0])
})

// Unsent messages exist nowhere else, so the outbox is the one store that stays strict.
test('malformed current v4 outbox row fails at repository open', async ({ page }) => {
  await seedMalformedCurrentVersion(page, 'outbox')
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/lib/imRepository.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    let error = ''
    let loaded = -1
    try {
      const repository = await repositoryModule.openImRepository('account-a')
      loaded = Object.values(repository.snapshot()).reduce((sum: number, rows) => sum + (rows as unknown[]).length, 0)
      repository.close()
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    return { error, loaded }
  })

  expect(result.error).toContain('invalid current outbox row')
  expect(result.loaded).toBe(-1)
})

// The rest is a cache of what the server says: a row this build rejects drops alone, here and on disk, and the next whole
// list read brings it back (@@@row-level-cache).
for (const store of ['identity', 'profile', 'chat', 'roster'] as const) {
  test(`malformed current ${store} row drops alone, and the rest stays`, async ({ page }) => {
    await expectDroppedAlone(page, store)
  })
}

// A malformed legacy message window can be discarded without aborting the migration.
for (const shape of ['envelope-mismatch', 'cursor-mismatch', 'duplicate-id'] as const) {
  test(`${shape} in a legacy message window upgrades into the current database without the window`, async ({ page }) => {
    await seedVersionTwo(page, shape)
    expect(await openLegacyUpgrade(page)).toMatchObject({ error: '', version: CURRENT_SCHEMA_VERSION })
  })
}

for (const invalid of ['missing-meta', 'invalid-meta', 'malformed-outbox'] as const) {
  test(`${invalid} aborts the whole upgrade and leaves the complete v2 schema`, async ({ page }) => {
    await seedVersionTwo(page, invalid)
    const before = await dumpLegacyDatabase(page)

    const result = await page.evaluate(async () => {
      const moduleUrl = '/src/lib/localSyncDb.ts'
      const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
      let error = ''
      try {
        await repositoryModule.openLocalSyncDb()
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught)
      }
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('gugu.localSync.v1')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const stores = Array.from(database.objectStoreNames)
      const version = database.version
      database.close()
      return { error, stores, version }
    })

    expect(result.error).toContain('Local IM schema v2 migration failed')
    expect(result.version).toBe(2)
    expect(result.stores.sort()).toEqual(['chatCursor', 'messages', 'meta', 'outbox', 'profiles', 'roster'])
    expect(await dumpLegacyDatabase(page)).toEqual(before)
  })
}

type VersionTwoShape = 'valid' | 'missing-meta' | 'invalid-meta' | 'malformed-outbox' | 'envelope-mismatch' | 'cursor-mismatch' | 'duplicate-id'

async function seedVersionTwo(page: Page, shape: VersionTwoShape): Promise<void> {
  const firstMessage = messageValue()
  const secondMessage = messageValue({ id: 'message-2', seq: 2, content: 'second' })
  await page.evaluate(async ({ name, shape, firstMessage, secondMessage }) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 2)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        const database = request.result
        database.createObjectStore('meta', { keyPath: 'key' })
        const messages = database.createObjectStore('messages', { keyPath: ['chatId', 'seq'] })
        messages.createIndex('chatId', 'chatId')
        database.createObjectStore('chatCursor', { keyPath: 'chatId' })
        const roster = database.createObjectStore('roster', { keyPath: ['chatId', 'userId'] })
        roster.createIndex('chatId', 'chatId')
        database.createObjectStore('profiles', { keyPath: 'userId' })
        const outbox = database.createObjectStore('outbox', { keyPath: 'clientMessageId' })
        outbox.createIndex('chatId', 'chatId')
      }
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction(
          ['meta', 'messages', 'chatCursor', 'roster', 'profiles', 'outbox'],
          'readwrite',
        )
        if (shape !== 'missing-meta') {
          transaction.objectStore('meta').put({
            key: 'session',
            schemaVersion: shape === 'invalid-meta' ? 1 : 2,
            userId: 'account-a',
          })
        }
        transaction.objectStore('messages').put({
          chatId: shape === 'envelope-mismatch' ? 'wrong-chat' : 'chat-1',
          seq: 1,
          message: firstMessage,
        })
        if (shape === 'duplicate-id') transaction.objectStore('messages').put({
          chatId: 'chat-2', seq: 2,
          message: { ...secondMessage, id: 'message-1', chat_id: 'chat-2' },
        })
        transaction.objectStore('chatCursor').put({
          chatId: 'chat-1', maxSeq: shape === 'cursor-mismatch' ? 99 : shape === 'valid' ? 2 : 1,
          oldestSeq: 1, hasMoreOlder: false,
        })
        transaction.objectStore('profiles').put({ userId: 'identity-1', display_name: 'One', type: 'human' })
        transaction.objectStore('roster').put({ chatId: 'chat-1', userId: 'identity-1', role: 'member', type: 'human' })
        if (shape === 'valid') {
          transaction.objectStore('messages').put({
            chatId: 'chat-1', seq: 2,
            message: secondMessage,
          })
          transaction.objectStore('profiles').put({ userId: 'identity-2', display_name: 'Two', type: 'human' })
          transaction.objectStore('roster').put({ chatId: 'chat-1', userId: 'identity-2', role: 'member', type: 'human' })
        }
        const validOutbox = (id: string, senderUserId: string) => ({
          clientMessageId: id,
          chatId: 'chat-1',
          senderUserId,
          payload: {
            content: id,
            contentType: 'text',
            toUserIds: null,
            replyToMessageId: null,
            threadRootId: null,
            isThreadRoot: false,
            isWhisper: false,
          },
          state: 'pending',
          attempts: 0,
          lastError: null,
          enqueuedAt: '2026-08-09T00:00:00.000Z',
          updatedAt: '2026-08-09T00:00:00.000Z',
        })
        transaction.objectStore('outbox').put(
          shape === 'malformed-outbox'
            ? { ...validOutbox('outbox-a', 'account-a'), payload: { content: 42 } }
            : validOutbox('outbox-a', 'account-a'),
        )
        if (shape === 'valid') transaction.objectStore('outbox').put(validOutbox('outbox-b', 'account-b'))
        transaction.oncomplete = () => {
          database.close()
          resolve()
        }
        transaction.onerror = () => reject(transaction.error)
      }
    })
  }, { name: DB_NAME, shape, firstMessage, secondMessage })
}

async function seedVersionOne(page: Page, shape: 'valid' | 'envelope-mismatch' = 'valid'): Promise<void> {
  const firstMessage = messageValue()
  const secondMessage = messageValue({ id: 'message-2', seq: 2, content: 'second' })
  await page.evaluate(async ({ name, shape, firstMessage, secondMessage }) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        const database = request.result
        database.createObjectStore('meta', { keyPath: 'key' })
        const messages = database.createObjectStore('messages', { keyPath: ['chatId', 'seq'] })
        messages.createIndex('chatId', 'chatId')
        database.createObjectStore('chatCursor', { keyPath: 'chatId' })
        const roster = database.createObjectStore('roster', { keyPath: ['chatId', 'userId'] })
        roster.createIndex('chatId', 'chatId')
        database.createObjectStore('profiles', { keyPath: 'userId' })
      }
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction(['meta', 'messages', 'chatCursor', 'roster', 'profiles'], 'readwrite')
        transaction.objectStore('meta').put({ key: 'session', schemaVersion: 1, userId: 'account-a' })
        transaction.objectStore('messages').put({
          chatId: shape === 'envelope-mismatch' ? 'wrong-chat' : 'chat-1', seq: 1,
          message: firstMessage,
        })
        transaction.objectStore('messages').put({
          chatId: 'chat-1', seq: 2,
          message: secondMessage,
        })
        transaction.objectStore('chatCursor').put({ chatId: 'chat-1', maxSeq: 2, oldestSeq: 1, hasMoreOlder: false })
        transaction.objectStore('profiles').put({ userId: 'identity-1', display_name: 'One', type: 'human' })
        transaction.objectStore('roster').put({ chatId: 'chat-1', userId: 'identity-1', role: 'member', type: 'human' })
        transaction.objectStore('profiles').put({ userId: 'identity-2', display_name: 'Two', type: 'human' })
        transaction.objectStore('roster').put({ chatId: 'chat-1', userId: 'identity-2', role: 'member', type: 'human' })
        transaction.oncomplete = () => { database.close(); resolve() }
        transaction.onerror = () => reject(transaction.error)
      }
    })
  }, { name: DB_NAME, shape, firstMessage, secondMessage })
}

async function seedEmptyLegacy(page: Page, version: 1 | 2, maxSeq: number): Promise<void> {
  await page.evaluate(async ({ name, version, maxSeq }) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, version)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        const database = request.result
        database.createObjectStore('meta', { keyPath: 'key' })
        database.createObjectStore('messages', { keyPath: ['chatId', 'seq'] })
        database.createObjectStore('chatCursor', { keyPath: 'chatId' })
        database.createObjectStore('profiles', { keyPath: 'userId' })
        database.createObjectStore('roster', { keyPath: ['chatId', 'userId'] })
        if (version === 2) database.createObjectStore('outbox', { keyPath: 'clientMessageId' })
      }
      request.onsuccess = () => {
        const database = request.result
        const stores = Array.from(database.objectStoreNames)
        const transaction = database.transaction(stores, 'readwrite')
        transaction.objectStore('meta').put({ key: 'session', schemaVersion: version, userId: 'account-a' })
        transaction.objectStore('chatCursor').put({ chatId: 'chat-1', oldestSeq: 0, maxSeq, hasMoreOlder: true })
        transaction.oncomplete = () => { database.close(); resolve() }
        transaction.onerror = () => reject(transaction.error)
      }
    })
  }, { name: DB_NAME, version, maxSeq })
}

async function openLegacyUpgrade(page: Page): Promise<{ error: string; version: number }> {
  return page.evaluate(async () => {
    const moduleUrl = '/src/lib/localSyncDb.ts'
    const repositoryModule = await import(/* @vite-ignore */ moduleUrl)
    let error = ''
    try {
      const adapter = await repositoryModule.openLocalSyncDb()
      await adapter.loadAccount('account-a')
      adapter.close()
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const version = database.version
    database.close()
    return { error, version }
  })
}

async function dumpLegacyDatabase(page: Page): Promise<Record<string, unknown[]>> {
  return page.evaluate(async (name) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const stores = Array.from(database.objectStoreNames)
    const transaction = database.transaction(stores, 'readonly')
    const entries = await Promise.all(stores.map((store) => new Promise<[string, unknown[]]>((resolve, reject) => {
      const request = transaction.objectStore(store).getAll()
      request.onsuccess = () => resolve([store, request.result])
      request.onerror = () => reject(request.error)
    })))
    database.close()
    return Object.fromEntries(entries)
  }, DB_NAME)
}

function healthyRows() {
  const at = '2026-08-09T00:00:00.000Z'
  const accountId = 'account-a'
  return {
    identity: [{ accountId, id: 'identity-ok', value: {
      id: 'identity-ok', type: 'human', display_name: 'Healthy', avatar: null, gugu_number: null, bio: null, owner_user_id: null,
      agent_public: null, desired_status: null, device_id: null, category: null, is_official: null, local_path: null, created_at: null, updated_at: at,
    } }],
    chat: [{ accountId, id: 'chat-ok', order: 0, value: { id: 'chat-ok', kind: 'group', name: 'Healthy', created_at: at } }],
    membership: [{ accountId, chatId: 'chat-ok', identityId: 'identity-ok', value: { role: 'member' } }],
    message: [{
      accountId, id: 'message-ok', chatId: 'chat-ok', streamId: 'main:chat-ok', seq: 1,
      value: messageValue({ id: 'message-ok', chat_id: 'chat-ok' }),
    }],
    stream: [{ accountId, id: 'main:chat-ok', chatId: 'chat-ok', kind: 'main', rootMessageId: null }],
    presence: [{ accountId, identityId: 'identity-ok', value: { state: 'online' } }],
    outbox: [{ accountId, id: 'outbox-ok', value: {
      clientMessageId: 'outbox-ok', chatId: 'chat-ok', senderUserId: accountId,
      payload: { content: 'keep', contentType: 'text', toUserIds: null, replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
      state: 'pending', attempts: 0, lastError: null, enqueuedAt: at, updatedAt: at,
    } }],
    view: [
      { accountId, key: 'list-scroll', value: { top: 0 } },
      { accountId, key: 'message-window:chat-ok', value: { oldestSeq: 1, maxSeq: 1, hasMoreOlder: false } },
    ],
    sync_state: [
      { accountId, key: 'account-revision-cursor', value: { revision: '9' } },
      { accountId, key: 'other', value: 1 },
    ],
  }
}

/** Healthy rows written through the repository, then one malformed row of `store` put straight into the database. */
async function expectDroppedAlone(page: Page, store: 'identity' | 'profile' | 'chat' | 'roster'): Promise<void> {
  const result = await page.evaluate(async ({ store, database }) => {
    const repositoryUrl = '/src/lib/imRepository.ts'
    const conversationUrl = (globalThis as { __conversationModule?: string }).__conversationModule!
    const repositoryModule = await import(/* @vite-ignore */ repositoryUrl)
    const { emptyConversation } = await import(/* @vite-ignore */ conversationUrl)
    const rowKeys = (repository: { snapshot(): Record<string, Array<{ id: string }>> }) => Object.fromEntries(
      Object.entries(repository.snapshot()).map(([name, rows]) => [name, rows.map((row) => row.id).sort()]))
    const written = await repositoryModule.openImRepository('account-a')
    await written.transaction((transaction: Record<string, (...args: unknown[]) => void>) => {
      transaction.putIdentity({
        id: 'identity-ok', type: 'human', display_name: 'Healthy', avatar: null, gugu_number: null, bio: null, owner_user_id: null,
        agent_public: null, desired_status: null, device_id: null, category: null, is_official: null, local_path: null, created_at: null,
        updated_at: '2026-08-09T00:00:00.000Z',
      })
      transaction.putChat(emptyConversation('chat-ok'), null)
      transaction.putRoster({ chat_id: 'chat-ok', v: 1, seats: [] })
    })
    written.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const malformed = {
      identity: { accountId: 'account-a', id: 'bad', value: null },
      profile: { accountId: 'account-a', id: 'bad', value: { id: 'bad', bio: 42 } },
      chat: { accountId: 'account-a', id: 'bad', value: { id: 42 } },
      roster: { accountId: 'account-a', id: 'bad', value: { chat_id: 42 } },
    }[store]
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(database)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const opened = request.result
        const transaction = opened.transaction(store, 'readwrite')
        transaction.objectStore(store).put(malformed)
        transaction.oncomplete = () => { opened.close(); resolve() }
        transaction.onerror = () => reject(transaction.error)
      }
    })
    const dropped: Array<{ store: string; key: string; reason: string }> = []
    const consoleError = console.error
    console.error = (message: unknown, fields: { dropped?: Array<{ store: string; key: string; reason: string }> }) => {
      if (String(message).startsWith('[im/local-cache]')) dropped.push(...fields.dropped!)
    }
    try {
      const repository = await repositoryModule.openImRepository('account-a')
      const opened = rowKeys(repository)
      const droppedAtFirstOpen = [...dropped]
      repository.close()
      await new Promise((resolve) => setTimeout(resolve, 0))
      dropped.length = 0
      const reopened = await repositoryModule.openImRepository('account-a')
      const afterReopen = rowKeys(reopened)
      reopened.close()
      return { opened, droppedAtFirstOpen, afterReopen, droppedAfterReopen: dropped }
    } finally {
      console.error = consoleError
    }
  }, { store, database: CURRENT_DB_NAME })

  const healthy = { identity: ['identity-ok'], profile: ['identity-ok'], chat: ['chat-ok'], roster: ['chat-ok'], outbox: [] }
  expect(result.droppedAtFirstOpen).toEqual([expect.objectContaining({ store, key: 'bad', reason: expect.stringContaining(`invalid current ${store} row`) })])
  expect(result.opened).toEqual(healthy)
  expect(result.afterReopen).toEqual(healthy)
  expect(result.droppedAfterReopen).toEqual([])
}

async function seedMalformedCurrentVersion(
  page: Page,
  malformedStore: 'identity' | 'chat' | 'membership' | 'outbox' | 'view' | 'sync_state',
): Promise<void> {
  await page.evaluate(async ({ name, malformedStore, malformedMessage, healthy }) => {
    const keyPaths: Record<string, string[]> = {
      identity: ['accountId', 'id'], chat: ['accountId', 'id'], membership: ['accountId', 'chatId', 'identityId'],
      message: ['accountId', 'id'], stream: ['accountId', 'id'], presence: ['accountId', 'identityId'],
      outbox: ['accountId', 'id'], view: ['accountId', 'key'], sync_state: ['accountId', 'key'],
    }
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 4)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        for (const [storeName, keyPath] of Object.entries(keyPaths)) {
          const store = request.result.createObjectStore(storeName, { keyPath })
          store.createIndex('accountId', 'accountId')
          if (storeName === 'message') {
            store.createIndex('accountChatSeq', ['accountId', 'chatId', 'seq'])
            store.createIndex('accountStreamSeq', ['accountId', 'streamId', 'seq'])
          }
          if (storeName === 'membership') store.createIndex('accountChat', ['accountId', 'chatId'])
        }
      }
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction(Object.keys(keyPaths), 'readwrite')
        for (const [storeName, rows] of Object.entries(healthy)) {
          for (const row of rows) transaction.objectStore(storeName).put(row)
        }
        const rows = {
          identity: { accountId: 'account-a', id: 'identity-1', value: null },
          chat: { accountId: 'account-a', id: 'chat-1', order: 'first', value: { id: 42 } },
          membership: { accountId: 'account-a', chatId: 'chat-1', identityId: 'identity-1', value: { role: 42 } },
          message: { accountId: 'account-a', id: 'message-1', chatId: 'chat-1', streamId: 'main:chat-1', seq: -1, value: malformedMessage },
          stream: { accountId: 'account-a', id: 'main:chat-1', chatId: 42, kind: 'other', rootMessageId: null },
          presence: { accountId: 'account-a', identityId: 'identity-1', value: null },
          outbox: { accountId: 'account-a', id: 'outbox-1', value: { clientMessageId: 'different-id' } },
          view: { accountId: 'account-a', key: ' ', value: null },
          sync_state: { accountId: 'account-a', key: ' ', value: null },
        }
        transaction.objectStore(malformedStore).put(rows[malformedStore])
        transaction.oncomplete = () => { database.close(); resolve() }
        transaction.onerror = () => reject(transaction.error)
      }
    })
  }, { name: DB_NAME, malformedStore, malformedMessage: messageValue({ seq: -1 }), healthy: healthyRows() })
}

