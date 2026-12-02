import { join } from 'path'
import { app, BrowserWindow, ipcMain, shell, webContents } from 'electron'
import { resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { accountAttachmentsEndpoint, drawImagePreviews } from '@gugu/core/cloud/attachmentsApi'
import { subscribeBackendRecovered } from '@gugu/core/cloud/backendReachability'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import type { SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { nodeImagePreview } from '@gugu/core/local/files/nodeImagePreview'
import { egress } from '@gugu/core/shared/egress'
import { readDocumentNow } from '@shared/extensions/chat-folder-text'
import type { BuildSocialBridgeDeps, DesktopGuguMcpHost } from '../acp-engine-utils'
import { createAttachmentUploadHost } from '../attachmentUploadHost'
import { createDesktopFileAccess, signedInFileRpc } from '../desktopFileAccess'
import { rendererImagePreview } from '../imagePreview'
import { createLogger } from '../lib/logger'
import { createNativeFileHost, registerNativeFileIpc } from '../nativeFileHost'
import { writeSessionCopy } from '../projectFilePublication'
import { remoteFileStreams, type HeldFileSshLinks } from '../projectFileSsh'
import { trackRemoteFileDirectory } from '../remoteFileOpen'
import { makeChatClient, makeIdentityClient } from '../supabase'
import { loadAppFiles, loadFileSync } from './host-api/app-host'
import { loadPreviewProtocol, setMachineFileStreams } from './host-api/file-streams'
import { sessionpageSurfaceKey } from './session-surface'

export function installDesktopFileHost({
  readAuth, requireAuth, links, linkReaches, loadEmdashBridge, hasEmdashBridge, extensionActionsFor,
}: {
  readAuth: RuntimeAuthProvider['getAuth']
  requireAuth: () => Promise<RuntimeAuth>
  links: () => HeldFileSshLinks | null
  linkReaches: (deviceId: string) => Promise<boolean>
  loadEmdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'emdashProjectRoot'> | null
  hasEmdashBridge: () => boolean
  extensionActionsFor: (sessionId: string) => NonNullable<BuildSocialBridgeDeps['runExtensionAction']>
}) {
  const remoteFileTempRoot = join(app.getPath('userData'), 'cache', 'remote-files')
  const remoteFileOpenDirectories = new Set<string>()
  const desktopFiles = createDesktopFileAccess({ auth: readAuth, tempRoot: remoteFileTempRoot,
    rpc: signedInFileRpc(readAuth, makeChatClient),
    fetch: egress.fetch, links,
    root: async projectId => { const bridge = loadEmdashBridge(); if (!bridge) throw new Error('Project registry is unavailable'); return bridge.emdashProjectRoot(projectId) },
    deviceStore: join(resolveGuguHome(process.env), 'project-files'), home: resolveGuguHome(process.env),
    settings: accessToken => makeIdentityClient(accessToken) as unknown as SettingsTableClient,
  })
  // A file on another of this account's machines streams over its device link (`@@@machine-file-stream`).
  setMachineFileStreams(remoteFileStreams(() => links() ?? null, async () => (await requireAuth()).userId, linkReaches))
  function drainProjectFiles() { void desktopFiles.drain().catch(error => createLogger('files').warn({ error: String(error) }, 'Project transfer reconciliation failed')) }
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
  const nativeFiles = createNativeFileHost({ root: remoteFileTempRoot, attachments: attachmentUploads,
    owner: async () => (await readAuth())?.userId ?? null,
    alive: scope => !!webContents.fromId(scope) && !webContents.fromId(scope)!.isDestroyed(),
    local: desktopFiles.providers.local, ssh: desktopFiles.providers.ssh, publish: (chat, file, actor, message, session) => desktopFiles.publish(chat, file, null, actor, { message, ...(session ? { session: true, itemId: session.itemId } : {}) }),
    sessionCopy: (name, bytes, mimeType) => writeSessionCopy(join(resolveGuguHome(process.env), 'attachments'), name, bytes, mimeType), publication: desktopFiles.publish.local,
    openPath: path => shell.openPath(path), published: directory => trackRemoteFileDirectory(remoteFileOpenDirectories, directory),
    stored: sha256 => desktopFiles.here(sha256),
    records: { known: desktopFiles.knownFile, sent: desktopFiles.recordSent, refused: desktopFiles.forgetFile },
    serve: async (sha256, contentType, file) => {
      const { createBytesPreview, releasePreview } = await loadPreviewProtocol()
      const { url, previewId } = createBytesPreview(sha256, contentType, file)
      return { url, release: () => releasePreview(previewId) }
    },
    cloud: { ...desktopFiles.cloud,
      download: (scope, context, name, known) => desktopFiles.download(context.ref, context.actor,
        async () => (await loadAppFiles()).askSaveTarget(webContents.fromId(scope) ?? null, name), known, context.signal),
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
      // A live text file has no stored bytes: its text is the file service's, read as the Files App reads it.
      readDocument: async (itemId, accessToken, actorId) => {
        const { fileServiceUrl } = await loadFileSync()
        return readDocumentNow({ filesUrl: fileServiceUrl, fetch: (...args) => egress.fetch(...args) }, accessToken, itemId, actorId)
      },
      publishFile: (chat, file, actor, message, next, parentId) => desktopFiles.publish(chat, file, parentId ?? null, actor, { message, next }),
      attachments: attachmentUploads,
      grantKey: sessionpageSurfaceKey(sessionId),
      nativeSessionId: sessionId,
      runHostAction: runAction,
      runSessionAction: runAction,
      // @@@2374 No auth: writing files and installing Apps call no cloud API for the person. Without the bridge this leg
      // is not wired, so gugu_session's app_* actions fail when called rather than look usable.
      ...(hasEmdashBridge() ? { runExtensionAction: extensionActionsFor(sessionId) } : {}),
    }
  }
  registerNativeFileIpc(ipcMain, nativeFiles, error => createLogger('files').warn({ error: String(error) }, 'Native file operation failed'))
  app.on('will-quit', () => { attachmentUploads.dispose(); void nativeFiles.drop().catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed')) })

  return { remoteFileTempRoot, remoteFileOpenDirectories, desktopFiles, nativeFiles, drainProjectFiles, resumeDeclaredUploads, sessionSocialBridge }
}
