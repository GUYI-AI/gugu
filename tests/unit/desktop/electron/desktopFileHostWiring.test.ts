import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { createAttachmentUploadHost } from '../../../../apps/desktop/electron/attachmentUploadHost'

type UploadOptions = Parameters<typeof createAttachmentUploadHost>[0]

function loadFileWiring(accountProcessDevice?: (owner: string) => Promise<string | null>) {
  const getAuth = vi.fn<() => Promise<{ userId: string; accessToken: string } | null>>().mockResolvedValue(null)
  const attachmentUploads = { resume: vi.fn(async () => {}), dispose: vi.fn() }
  const createUploads = vi.fn((_options: UploadOptions) => attachmentUploads)
  const nativeFiles = { drop: vi.fn(async () => {}) }
  const createNativeFiles = vi.fn((_options: { attachments: typeof attachmentUploads; publication?: unknown }) => nativeFiles)
  const registerNativeFileIpc = vi.fn()
  const ipcMain = {}
  const subscribeBackendRecovered = vi.fn<(_recovered: () => void) => void>()
  const quitHandlers: (() => void)[] = []
  const publish = Object.assign(vi.fn(async () => null), { local: vi.fn(async () => false) })
  const desktopFiles = { providers: {}, cloud: {}, publish }
  const createDesktopFiles = vi.fn((_options: { settings(accessToken: string): unknown }) => desktopFiles)
  const makeIdentityClient = vi.fn((accessToken: string) => ({ identityFor: accessToken }))
  const liveWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const closedWindow = { isDestroyed: () => true, webContents: { send: vi.fn() } }
  const globals = {
    app: {
      getPath: () => '/fixture/userData',
      on: (event: string, handler: () => void) => {
        expect(event).toBe('will-quit')
        quitHandlers.push(handler)
      },
    },
    BrowserWindow: { getAllWindows: () => [liveWindow, closedWindow] },
    join,
    dataPath: join,
    accountHomeEnv: (directory: string) => ({ GUGU_HOME: join(directory, 'home') }),
    sessionDataDirFor: (root: string, accountId: string) => join(root, 'accounts', accountId),
    windowHeldFiles: (env: NodeJS.ProcessEnv) => ({ ...env, asWindow: 'yes' }),
    createDesktopFileAccess: createDesktopFiles,
    chatFileActions: vi.fn(() => vi.fn()), localFileActions: vi.fn(() => vi.fn()),
    setFolderFileActions: vi.fn(),
    makeIdentityClient,
    signedInFileRpc: vi.fn(),
    makeChatClient: vi.fn(),
    egress: { fetch: vi.fn() },
    resolveGuguHome: () => '/fixture/home',
    process: { env: {}, versions: { electron: '1' } },
    setMachineFileStreams: vi.fn(),
    remoteFileStreams: vi.fn(),
    linkReaches: vi.fn(),
    drawImagePreviews: vi.fn(),
    rendererImagePreview: vi.fn(),
    nodeImagePreview: vi.fn(),
    createAttachmentUploadHost: createUploads,
    accountAttachmentsEndpoint: async (config: { supabaseUrl: string; anonKey: string; getAccessToken(): Promise<string> }) => ({
      supabaseUrl: config.supabaseUrl, anonKey: config.anonKey, token: await config.getAccessToken(),
    }),
    getSupabaseAnonKey: () => 'anon',
    getSupabaseUrl: () => 'https://example.test',
    subscribeBackendRecovered,
    // @@@offline-now: main's file reads ask the system, through the egress, whether it is offline.
    setFileReadsOffline: vi.fn(),
    systemOnline: () => true,
    createNativeFileHost: createNativeFiles,
    registerNativeFileIpc,
    ipcMain,
    sessionpageSurfaceKey: (id: string) => `taskpage:${id}`,
    // The account tools (gugu-dev#2548): one per login, the same for every session.
    platformAudioTranscription: () => ({ tool: 'transcription' }),
    platformVideoGeneration: () => ({ tool: 'video' }),
    platformImageGeneration: () => ({ tool: 'image' }),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-file-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const { sessionSocialBridge } = runInNewContext(`${outputText}\nexports.installDesktopFileHost(options)`, {
    require: () => globals,
    exports: {},
    process: globals.process,
    options: {
      readAuth: getAuth,
      requireAuth: vi.fn(),
      accountProcessDevice,
      links: () => null,
      linkReaches: globals.linkReaches,
      hasEmdashBridge: () => false,
      appActionsFor: vi.fn(),
    },
  }) as {
    sessionSocialBridge: (host: object, id: string, runAction: () => void, reads?: 'session' | 'terminal') => object
  }
  return {
    publish, createDesktopFiles, makeIdentityClient, getAuth, uploads: createUploads.mock.calls[0]![0], attachmentUploads, nativeFiles, createNativeFiles,
    registerNativeFileIpc, ipcMain, subscribeBackendRecovered, quitHandlers, liveWindow, closedWindow, sessionSocialBridge,
  }
}

describe('desktop file host wiring', () => {
  it('reads the current token for a pending upload and refuses to send under a different account', async () => {
    const f = loadFileWiring()
    await expect(f.uploads.account()).resolves.toBeNull()
    f.getAuth.mockResolvedValue({ userId: 'owner-a', accessToken: 'token-old' })
    const account = await f.uploads.account()
    expect(account).toMatchObject({ id: 'owner-a', home: '/fixture/home' })
    f.getAuth.mockResolvedValue({ userId: 'owner-a', accessToken: 'token-current' })
    await expect(account!.endpoint()).resolves.toMatchObject({ token: 'token-current' })
    f.getAuth.mockResolvedValue({ userId: 'owner-b', accessToken: 'token-other' })
    await expect(account!.endpoint()).rejects.toThrow('Attachment upload account changed')
  })

  it('keeps what a window sends in the home the account\'s own process reads', () => {
    type Files = { accountEnv(accountId: string): { GUGU_HOME?: string; asWindow?: string } }
    const window = loadFileWiring(async () => 'device').createDesktopFiles.mock.calls[0]![0] as unknown as Files
    // As the window: its records go in a file of its own (`@@@held-files-two-writers`).
    expect(window.accountEnv('owner-a')).toEqual({ GUGU_HOME: join('/fixture/userData', 'accounts', 'owner-a', 'home'), asWindow: 'yes' })
    // An account's own process (and a server) keeps them in its own home, the one its environment names.
    const own = loadFileWiring().createDesktopFiles.mock.calls[0]![0] as unknown as Files
    expect(own.accountEnv('owner-a')).toEqual({})
  })

  it('shares the upload host with native IPC and every session surface', () => {
    const f = loadFileWiring()
    const action = vi.fn()
    expect(f.createNativeFiles.mock.calls[0]?.[0].attachments).toBe(f.attachmentUploads)
    expect(f.registerNativeFileIpc).toHaveBeenCalledExactlyOnceWith(f.ipcMain, f.nativeFiles, expect.any(Function))
    expect(f.sessionSocialBridge({}, 'record', action, 'session')).toMatchObject({
      attachments: f.attachmentUploads, grantKey: 'taskpage:record', ownerReads: 'session', runHostAction: action,
      transcribeAudio: { tool: 'transcription' },
      generateVideo: { tool: 'video' },
      generateImage: { tool: 'image' },
    })
    expect(f.sessionSocialBridge({}, 'terminal', action, 'terminal')).toMatchObject({
      attachments: f.attachmentUploads, grantKey: 'taskpage:terminal', ownerReads: 'terminal', runSessionAction: action,
      transcribeAudio: { tool: 'transcription' },
      generateVideo: { tool: 'video' },
      generateImage: { tool: 'image' },
    })
    const side = f.sessionSocialBridge({}, 'side', action)
    expect(side).not.toHaveProperty('ownerReads')
    expect(side).toHaveProperty('transcribeAudio', { tool: 'transcription' })
    expect(side).toHaveProperty('generateVideo', { tool: 'video' })
    expect(side).toHaveProperty('generateImage', { tool: 'image' })
  })

  it('every way a file goes into a chat asks the one publisher, which reads this device\'s setting as the account', async () => {
    const f = loadFileWiring()
    expect(f.createNativeFiles.mock.calls[0]?.[0].publication).toBe(f.publish.local)
    expect(f.createDesktopFiles.mock.calls[0]![0].settings('token-now')).toEqual({ identityFor: 'token-now' })
    expect(f.makeIdentityClient).toHaveBeenCalledExactlyOnceWith('token-now')
    const bridge = f.sessionSocialBridge({}, 'record', vi.fn(), 'session') as { publishFile(...args: unknown[]): Promise<unknown> }
    const file = { name: 'a.bin', path: '/a.bin', size: 1, contentType: 'application/octet-stream' }, next = { itemId: 'item', expectedAt: 'stamp' }
    await bridge.publishFile('chat', file, 'agent', { message_id: 'm' }, next, 'folder')
    expect(f.publish).toHaveBeenCalledExactlyOnceWith('chat', file, 'folder', 'agent', { message: { message_id: 'm' }, next })
  })

  it('resumes pending uploads on recovery, broadcasts only to live windows and disposes on quit', () => {
    const f = loadFileWiring()
    f.subscribeBackendRecovered.mock.calls[0]![0]()
    expect(f.attachmentUploads.resume).toHaveBeenCalledOnce()
    const progress = { messageId: 'message-1', sha256: 'a'.repeat(64), name: 'notes.txt', loaded: 1, total: 2, attempt: 1 }
    f.uploads.progress(progress)
    expect(f.liveWindow.webContents.send).toHaveBeenCalledExactlyOnceWith('attachments:progress', progress)
    expect(f.closedWindow.webContents.send).not.toHaveBeenCalled()
    // Main's backend answering again tells the live windows their file reads may go again.
    f.subscribeBackendRecovered.mock.calls[1]![0]()
    expect(f.liveWindow.webContents.send).toHaveBeenLastCalledWith('files:back')
    expect(f.closedWindow.webContents.send).not.toHaveBeenCalled()
    expect(f.quitHandlers).toHaveLength(1)
    f.quitHandlers[0]!()
    expect(f.attachmentUploads.dispose).toHaveBeenCalledOnce()
    expect(f.nativeFiles.drop).toHaveBeenCalledOnce()
  })
})
