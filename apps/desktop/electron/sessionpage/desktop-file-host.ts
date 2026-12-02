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
  readAuth, requireAuth, links, linkReaches, loadEmdashBridge, hasEmdashBridge, appActionsFor,
}: {
  readAuth: RuntimeAuthProvider['getAuth']
  requireAuth: () => Promise<RuntimeAuth>
  links: () => HeldFileSshLinks | null
  linkReaches: (deviceId: string) => Promise<boolean>
  loadEmdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'emdashProjectRoot'> | null
  hasEmdashBridge: () => boolean
  appActionsFor: (sessionId: string) => NonNullable<BuildSocialBridgeDeps['runAppAction']>
}) {
  const remoteFileTempRoot = join(app.getPath('userData'), 'cache', 'remote-files')
  const remoteFileOpenDirectories = new Set<string>()
  const desktopFiles = createDesktopFileAccess({ auth: readAuth, tempRoot: remoteFileTempRoot,
    rpc: signedInFileRpc(readAuth, makeChatClient),
    fetch: egress.fetch, links,
    root: async projectId => { const bridge = loadEmdashBridge(); if (!bridge) throw new Error('Project registry is unavailable'); return bridge.emdashProjectRoot(projectId) },
    deviceStore: join(resolveGuguHome(process.env), 'project-files'), home: resolveGuguHome(process.env),
  })
  // @@@machine-file-stream: another machine serves its files over the device link.
  setMachineFileStreams(remoteFileStreams(() => links() ?? null, async () => (await requireAuth()).userId, linkReaches))
  function drainProjectFiles() { void desktopFiles.drain().catch(error => createLogger('files').warn({ error: String(error) }, 'Project transfer reconciliation failed')) }
  // The desktop main window’s renderer draws previews, keeping decoding off the main thread.
  // Headless Node uses sharp. ❌ Loading sharp into Electron would clash with Electron’s glib on Linux (libvips).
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
  // Main resumes its pending uploads at startup, sign-in and backend recovery.
  subscribeBackendRecovered(resumeDeclaredUploads)
  const nativeFiles = createNativeFileHost({ root: remoteFileTempRoot, attachments: attachmentUploads,
    owner: async () => (await readAuth())?.userId ?? null,
    alive: scope => !!webContents.fromId(scope) && !webContents.fromId(scope)!.isDestroyed(),
    local: desktopFiles.providers.local, ssh: desktopFiles.providers.ssh, publish: (chat, file, actor, message, session) => desktopFiles.publish(chat, file, null, actor, undefined, { message, ...(session ? { session: true, itemId: session.itemId } : {}) }),
    sessionCopy: (name, bytes, mimeType) => writeSessionCopy(join(resolveGuguHome(process.env), 'attachments'), name, bytes, mimeType), publication: async () => false,
    openPath: path => shell.openPath(path), published: directory => trackRemoteFileDirectory(remoteFileOpenDirectories, directory),
    stored: sha256 => desktopFiles.here(sha256),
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
  // ACP, terminal and side-chat sessions get the same file tools. ownerReads selects the record, terminal, or neither for a fork.
  const sessionSocialBridge = (
    host: DesktopGuguMcpHost, sessionId: string, runAction: BuildSocialBridgeDeps['runHostAction'],
    ownerReads?: BuildSocialBridgeDeps['ownerReads'],
  ): BuildSocialBridgeDeps => ({
    host,
    ...(ownerReads ? { ownerReads } : {}),
    resolveFile: desktopFiles.resolve,
    // Live text has no stored bytes. Read it through the file service as the Files App does.
    readDocument: async (itemId, accessToken, actorId) => readDocumentNow(
      { filesUrl: (await loadFileSync()).fileServiceUrl, fetch: (...args) => egress.fetch(...args) },
      accessToken, itemId, actorId,
    ),
    publishFile: (chat, file, actor, message, next, parentId) => desktopFiles.publish(chat, file, parentId ?? null, actor, undefined, { message, next }),
    attachments: attachmentUploads,
    grantKey: sessionpageSurfaceKey(sessionId),
    nativeSessionId: sessionId,
    runHostAction: runAction,
    runSessionAction: runAction,
    // @@@2374 Local writes and App installs do not use a cloud token. With no bridge, leave dispatch unwired so app_* reports unavailable.
    ...(hasEmdashBridge() ? { runAppAction: appActionsFor(sessionId) } : {}),
  })
  registerNativeFileIpc(ipcMain, nativeFiles, error => createLogger('files').warn({ error: String(error) }, 'Native file operation failed'))
  app.on('will-quit', () => { attachmentUploads.dispose(); void nativeFiles.drop().catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed')) })

  return { remoteFileTempRoot, remoteFileOpenDirectories, desktopFiles, nativeFiles, drainProjectFiles, resumeDeclaredUploads, sessionSocialBridge }
}
