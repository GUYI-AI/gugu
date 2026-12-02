import { join } from 'path'
import { app, BrowserWindow, ipcMain, shell, webContents } from 'electron'
import { resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { accountAttachmentsEndpoint, drawImagePreviews } from '@gugu/core/cloud/attachmentsApi'
import { subscribeBackendRecovered } from '@gugu/core/cloud/backendReachability'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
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
import { makeChatClient } from '../supabase'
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
  const home = resolveGuguHome(process.env)
  const desktopFiles = createDesktopFileAccess({ auth: readAuth, tempRoot: remoteFileTempRoot,
    rpc: signedInFileRpc(readAuth, makeChatClient),
    fetch: egress.fetch, links,
    root: async projectId => { const bridge = loadEmdashBridge(); if (!bridge) throw new Error('Project registry is unavailable'); return bridge.emdashProjectRoot(projectId) },
    deviceStore: join(home, 'project-files'), home,
  })
  setMachineFileStreams(remoteFileStreams(links, async () => (await requireAuth()).userId, linkReaches))
  function drainProjectFiles() { void desktopFiles.drain().catch(error => createLogger('files').warn({ error: String(error) }, 'Project transfer reconciliation failed')) }
  // Electron draws in the renderer because sharp's libvips conflicts with Electron's glib on Linux.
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
  subscribeBackendRecovered(resumeDeclaredUploads)
  const nativeFiles = createNativeFileHost({ root: remoteFileTempRoot, attachments: attachmentUploads,
    owner: async () => (await readAuth())?.userId ?? null,
    alive: scope => webContents.fromId(scope)?.isDestroyed() === false,
    local: desktopFiles.providers.local, ssh: desktopFiles.providers.ssh, publish: (chat, file, actor, message, session) => desktopFiles.publish(chat, file, null, actor, undefined, { message, ...(session ? { session: true, itemId: session.itemId } : {}) }),
    sessionCopy: (name, bytes, mimeType) => writeSessionCopy(join(resolveGuguHome(process.env), 'attachments'), name, bytes, mimeType), publication: async () => false,
    openPath: path => shell.openPath(path), published: directory => trackRemoteFileDirectory(remoteFileOpenDirectories, directory),
    stored: desktopFiles.here,
    versions: { known: desktopFiles.knownVersion, sent: desktopFiles.recordSent, refused: desktopFiles.forgetFile },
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
  // ACP, terminal and side-chat surfaces share this bridge; the side-chat omits ownerReads.
  const sessionSocialBridge = (
    host: DesktopGuguMcpHost, sessionId: string, runAction: BuildSocialBridgeDeps['runHostAction'],
    ownerReads?: BuildSocialBridgeDeps['ownerReads'],
  ): BuildSocialBridgeDeps => ({
    host,
    ...(ownerReads ? { ownerReads } : {}),
    resolveFile: desktopFiles.resolve,
    // A live text file has no stored bytes: its text is the file service's, read as the Files App reads it.
    readDocument: async (itemId, accessToken, actorId) =>
      readDocumentNow({ filesUrl: (await loadFileSync()).fileServiceUrl, fetch: egress.fetch }, accessToken, itemId, actorId),
    publishFile: (chat, file, actor, message, next, parentId) => desktopFiles.publish(chat, file, parentId ?? null, actor, undefined, { message, next }),
    attachments: attachmentUploads,
    grantKey: sessionpageSurfaceKey(sessionId),
    nativeSessionId: sessionId,
    runHostAction: runAction,
    runSessionAction: runAction,
    // @@@2374 App actions need the local bridge, even without cloud authentication.
    ...(hasEmdashBridge() ? { runExtensionAction: extensionActionsFor(sessionId) } : {}),
  })
  registerNativeFileIpc(ipcMain, nativeFiles, error => createLogger('files').warn({ error: String(error) }, 'Native file operation failed'))
  app.on('will-quit', () => { attachmentUploads.dispose(); void nativeFiles.drop().catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed')) })

  return { remoteFileTempRoot, remoteFileOpenDirectories, desktopFiles, nativeFiles, drainProjectFiles, resumeDeclaredUploads, sessionSocialBridge }
}
