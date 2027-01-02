import { join } from 'path'
import { app, BrowserWindow, clipboard, ipcMain, shell, webContents } from 'electron'
import { resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { accountAttachmentsEndpoint, drawImagePreviews } from '@gugu/core/cloud/attachmentsApi'
import { subscribeBackendRecovered } from '@gugu/core/cloud/backendReachability'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import type { SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { nodeImagePreview } from '@gugu/core/local/files/nodeImagePreview'
import { egress } from '@gugu/core/shared/egress'
import { setFileReadsOffline } from '@gugu/core/cloud/fileDownloadRetry'
import { systemOnline } from '../foundation/egress/system-online'
import type { BuildSocialBridgeDeps, DesktopGuguMcpHost } from '../acp-engine-utils'
import { accountHomeEnv } from '../account-closure/service'
import { createAttachmentUploadHost } from '../attachmentUploadHost'
import { createDesktopFileAccess, signedInFileRpc } from '../desktopFileAccess'
import { windowHeldFiles } from '../heldFileRecords'
import { rendererImagePreview, rendererMarkPicture } from '../imagePreview'
import { createLogger } from '../lib/logger'
import { createNativeFileHost, registerNativeFileIpc } from '../nativeFileHost'
import { remoteFileStreams, type HeldFileSshLinks } from '../projectFileSsh'
import { makeChatClient, makeIdentityClient } from '../supabase'
import { askSaveTarget, loadFileHandlers, setFolderFileActions } from './host-api/app-host'
import { sanitizeRemoteFileName } from '../remoteFileOpen'
import { fileSha256, openedCopy, rememberSave, savedCopy } from '../openedFile'
import { hostCopy } from '../host-locale-store'
import type { MacHelperClient } from '../device-actions/native/mac-helper-client'
import { macFileIcons } from '../device-actions/native/mac-file-icons'
import { chatFileActions, localFileActions } from '../chatFileActions'
import { keepInWindow } from '../session/main/core/keep-in-window'
import type { Keeping } from '../../shared/keeping'
import { loadPreviewProtocol, setMachineFileStreams } from './host-api/file-streams'
import { sessionpageSurfaceKey } from './session-surface'
import { platformAudioTranscription } from './sessionpage-platform-transcription'
import { platformVideoGeneration } from './sessionpage-platform-video'
import { nodeDrawAiMark } from './ai-image-label'
import { platformImageGeneration } from './sessionpage-platform-image'
import { dataPath } from '@gugu/core/local/state/localData'
import { sessionDataDirFor } from '../../shared/session-layout'

export function installDesktopFileHost({
  macHelper, readAuth, requireAuth, accountProcessDevice, links, linkReaches, hasEmdashBridge, appActionsFor, readOwnSessionExecution,
}: {
  macHelper: () => MacHelperClient | null
  readAuth: RuntimeAuthProvider['getAuth']
  requireAuth: () => Promise<RuntimeAuth>
  accountProcessDevice?: (owner: string) => Promise<string | null>
  links: () => HeldFileSshLinks | null
  linkReaches: (deviceId: string) => Promise<boolean>
  hasEmdashBridge: () => boolean
  readOwnSessionExecution?: (sessionId: string) => Promise<unknown> | undefined
  appActionsFor: (sessionId: string) => NonNullable<BuildSocialBridgeDeps['runAppAction']>
}) {
  const remoteFileTempRoot = dataPath(app.getPath('userData'), 'cache', 'remote-files')
  // @@@offline-now: main's file reads ask the system whether it is offline, and spend no retries then.
  setFileReadsOffline(() => !systemOnline())
  const downloads = join(app.getPath('downloads'), '咕咕')
  const desktopFiles = createDesktopFileAccess({ auth: readAuth, accountProcessDevice, tempRoot: remoteFileTempRoot, downloads,
    rpc: signedInFileRpc(readAuth, makeChatClient),
    fetch: egress.fetch, links,
    // @@@kept-files-account-home - A window publishes what the person sends as the account's device, and the account's
    // process is what answers other devices for it, from its own home: the kept copies and their records go there.
    accountEnv: accountProcessDevice
      ? accountId => windowHeldFiles(accountHomeEnv(sessionDataDirFor(app.getPath('userData'), accountId)))
      : () => process.env,
    home: resolveGuguHome(process.env),
    settings: accessToken => makeIdentityClient(accessToken) as unknown as SettingsTableClient,
  })
  // A file on another of this account's machines streams over its device link (`@@@machine-file-stream`).
  setMachineFileStreams(remoteFileStreams(() => links() ?? null, async () => (await requireAuth()).userId, linkReaches))
  /** A reader asked for a file this device keeps (`files.upload` on its device channel): it goes up for them. */
  function uploadHeldFile(request: unknown) { void desktopFiles.uploadHeld(request).catch(error => createLogger('files').warn({ error: String(error) }, 'Held file upload failed')) }
  // Every image main uploads (the composer's, an agent's, an App's, a project publication) offers a preview. The decoder
  // belongs to the runtime: the desktop is Electron, and its window's renderer draws (main never decodes a photo on its own
  // thread); the headless server is plain Node with no window and draws with sharp. sharp is never loaded into Electron:
  // its libvips clashes with the glib Electron loads on Linux.
  drawImagePreviews({ draw: process.versions.electron ? rendererImagePreview : nodeImagePreview, warn: error => createLogger('files/image-preview').warn({ error: String(error) }, 'Image preview offer failed') })
  const attachmentUploads = createAttachmentUploadHost({
    account: async () => {
      const auth = await readAuth()
      if (!auth?.userId || !auth.accessToken) return null
      return { id: auth.userId, home: resolveGuguHome(process.env), endpoint: async () => {
        const current = await readAuth()
        if (current?.userId !== auth.userId || !current.accessToken) throw new Error('Attachment upload account changed')
        return accountAttachmentsEndpoint({
          supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(), getAccessToken: async () => current.accessToken,
        })
      } }
    },
    result: result => createLogger('files/attachment-uploads')[result.outcome === 'failed' ? 'warn' : 'info'](result, 'Attachment upload outcome'),
    progress: event => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('attachments:progress', event) },
    warn: error => createLogger('files/attachment-uploads').warn({ error: String(error) }, 'Attachment upload failed; pending bytes remain on this device'),
  })
  const resumeDeclaredUploads = () => { void attachmentUploads.resume().catch(error => createLogger('files/attachment-uploads').warn({ error: String(error) }, 'Pending attachment uploads not read')) }
  // Main owns the desktop's pending uploads: it resumes them at start, at sign-in and when the backend comes back.
  subscribeBackendRecovered(resumeDeclaredUploads)
  // Main carries the desktop's file reads: its backend answering again is the windows' cue to read what the line failed.
  subscribeBackendRecovered(() => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('files:back') })
  const icons = new Map<string, string>()
  // What the system offers for a file on this computer, the same for a chat file's copy and a working copy's file.
  const system: Parameters<typeof localFileActions>[0] = {
    labels: () => hostCopy().fileActions,
    programs: async (path, name) => {
      try {
        const handlers = await loadFileHandlers()
        const programs = await (path ? handlers.fileHandlers(path) : handlers.handlersForDownload(name))
        const helper = process.platform === 'darwin' ? macHelper() : null
        if (!helper) return programs
        const missing = programs.map(program => program.id).filter(id => !icons.has(id))
        if (missing.length) {
          try {
            for (const [id, icon] of await macFileIcons(helper, missing, 40)) icons.set(id, icon)
          } catch (error) {
            createLogger('files').warn({ error }, 'Cannot load application icons')
          }
        }
        return programs.map(program => ({ ...program, icon: icons.get(program.id) }))
      }
      catch (error) { createLogger('files').warn({ error }, 'Cannot list file handlers'); return [] }
    },
    reveal: async path => (await loadFileHandlers()).revealFile(path),
    open: async (path, handler) => (await loadFileHandlers()).openFileWith({ path, handler }),
  }
  const fileActions = chatFileActions({
    metadata: context => desktopFiles.providers.metadata(context),
    local: async (context, sha) => {
      const home = resolveGuguHome(process.env)
      return await savedCopy(home, context.actor.accountId, sha) ?? openedCopy(home, downloads, sha)
    },
    keep: (scope, file, run) => keepInWindow(webContents.fromId(scope), [file], run),
    download: async (leave, { ref, actor }, name, sha, scope) => {
      const saved = await desktopFiles.download(leave, ref, actor, async revision => {
        const owner = webContents.fromId(scope)
        if (!owner || owner.isDestroyed() || sha !== revision) throw new Error(hostCopy().fileActions.changed)
        return askSaveTarget(owner, sanitizeRemoteFileName(name))
      }, null)
      if ('status' in saved) throw new Error(hostCopy().fileActions.unavailable)
      return saved.saved
    },
    withFile: async (leave, { ref, actor }, name, sha, run) => {
      const opened = await desktopFiles.openWith(leave, ref, actor, name, null, undefined, undefined, run, sha)
      if ('status' in opened) throw new Error(hostCopy().fileActions.unavailable)
    },
    copy: path => clipboard.writeText(path),
    ...system,
  })
  // A file written where the person said by any other door (an App page's download, bytes the window holds).
  setFolderFileActions(fileActions, localFileActions(system), async path => {
    const owner = (await readAuth())?.userId
    if (owner) await rememberSave(resolveGuguHome(process.env), owner, await fileSha256(path), path)
  })
  const nativeFiles = createNativeFileHost({ attachments: attachmentUploads, fileActions,
    owner: async () => (await readAuth())?.userId ?? null,
    alive: scope => !!webContents.fromId(scope) && !webContents.fromId(scope)!.isDestroyed(),
    local: desktopFiles.providers.local, ssh: desktopFiles.providers.ssh, publish: (chat, file, actor, message) => desktopFiles.publish(chat, file, undefined, actor, { message }),
    publishSend: (chat, files, actor) => desktopFiles.publish.send(chat, files, actor),
    publication: desktopFiles.publish.local,
    stored: sha256 => desktopFiles.here(sha256),
    records: { known: desktopFiles.knownFile, sent: desktopFiles.recordSent, refused: desktopFiles.forgetFile },
    serve: async (sha256, contentType, file) => {
      const { createBytesPreview, releasePreview } = await loadPreviewProtocol()
      const { url, previewId } = createBytesPreview(sha256, contentType, file)
      return { url, release: () => releasePreview(previewId) }
    },
    cloud: { ...desktopFiles.cloud,
      // The window asked before it sent these (`nativeDownload` takes its leave).
      download: (scope, context, name, known) => desktopFiles.download({} as Keeping, context.ref, context.actor,
        async () => askSaveTarget(webContents.fromId(scope) ?? null, name), known, context.signal),
      openWith: async (context, name, known, folder) => {
        const opened = await desktopFiles.openWith({} as Keeping, context.ref, context.actor, name, known, folder, context.signal, async path => {
          const error = await shell.openPath(path)
          if (error) throw new Error(`Could not open file: ${error}`)
        })
        if ('status' in opened) return opened
        return { saved: true, ...(opened.revision ? { revision: opened.revision } : {}) }
      },
    },
  })
  /**
   * The one social bridge every session surface wires (an ACP session, its side-chat fork, a terminal session): the same
   * file resolver and publisher, uploads and session actions, so no surface loses a tool another has. `ownerReads` says what
   * the owner reads of the session: its record (`session`), its terminal (`terminal`), or neither (a side chat).
   */
  function sessionSocialBridge(host: DesktopGuguMcpHost, sessionId: string, runAction: BuildSocialBridgeDeps['runHostAction'],
    ownerReads?: BuildSocialBridgeDeps['ownerReads']): BuildSocialBridgeDeps {
    return {
      host,
      ...(ownerReads ? { ownerReads } : {}),
      resolveFile: desktopFiles.resolve,
      transcribeAudio: platformAudioTranscription(),
      generateVideo: platformVideoGeneration(),
      // Drawn by the same split as previews: the window's canvas in Electron, sharp where there is no window.
      generateImage: platformImageGeneration(process.versions.electron ? rendererMarkPicture : nodeDrawAiMark),
      publishFile: (chat, file, actor, message, next, folder) => desktopFiles.publish(chat, file, folder, actor, { message, next }),
      attachments: attachmentUploads,
      grantKey: sessionpageSurfaceKey(sessionId),
      nativeSessionId: sessionId,
      ...(ownerReads && readOwnSessionExecution ? { readExecution: async () => readOwnSessionExecution(sessionId) } : {}),
      runHostAction: runAction,
      runSessionAction: runAction,
      // @@@2374 No auth: writing files and installing Apps call no cloud API for the person. Without the bridge this leg
      // is not wired, so gugu_session's app_* actions fail when called rather than look usable.
      ...(hasEmdashBridge() ? { runAppAction: appActionsFor(sessionId) } : {}),
    }
  }
  registerNativeFileIpc(ipcMain, nativeFiles, error => createLogger('files').warn({ error: String(error) }, 'Native file operation failed'))
  app.on('will-quit', () => { attachmentUploads.dispose(); void nativeFiles.drop().catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed')) })

  return { remoteFileTempRoot, desktopFiles, nativeFiles, uploadHeldFile, resumeDeclaredUploads, sessionSocialBridge }
}
