/**
 * @@@window-capabilities - Everything an account's process of this computer asks this computer's window for, one line
 * each: what it asks with, and what it gets back (`unknown`: whoever asked checks it, or it depends on the question).
 * Types only. Asking: `windowAsker` / `callWindow` (window-calls.ts). Answering, and what the window takes back when the
 * link is lost: `WindowAnswers` below, whose table (sessionpage/window-answers.ts, ssh-machines-host.ts) must have every line.
 *
 * Not here: the system keychain (foundation/secrets/window-keys.ts). It has a pipe of its own, which nothing but the
 * process it was made for can reach; this link is also what Apps and programs of the account come over.
 */
import type { AppHostActionCommand, AppHostActionResult, AppInstallConsentRequest, AppInstallConsentResult } from '@shared/extensions/host-actions'
import type { AppIconResult } from '@main/core/apps/app-icon'
import type { AppLink } from '@main/core/apps/app-link-events'
import type { NotificationRequest } from '@main/core/apps/app-notification-window'
import type { PageRequest } from '@main/core/apps/app-page-link'
import type { AppSurfaceRequest } from '@main/core/apps/app-surface-window'
import type { AppWindowRequest } from '@main/core/apps/app-window-link'
import type { TaskPageLeaseRequest } from '@main/core/apps/task-page-lease-window'
import type { TaskPageRequest } from '@main/core/apps/task-page-window'
import type { ComputerPageRequest } from '@main/core/browser/computer-tabs'
import type { WindowReadings, WindowReadingsAsk } from '@main/core/resource-monitor/window-readings'
import type { DeviceActionAsk } from '../device-actions/window-actions'
import type { MarkedByWindow, MarkRequest, ScaledByWindow, ScaleRequest } from '../imagePreview'
import type { PagePictureAsk } from '../page-picture-window'
import type { PictureSenderAsk } from '@main/core/app-pages/picture-sender-window'

export type WindowCapabilities = {
  /** Something a link or a notice opens: an App, a chat's file, a session. */
  act: { ask: AppHostActionCommand; answer: AppHostActionResult }
  /** The project the task list has another computer's session under. */
  listedSession: { ask: { sessionId: string; hint?: { deviceId?: string; projectId?: string } }; answer: string | null }
  appListChanged: { ask: null; answer: void }
  appMemberFaces: { ask: readonly { id: string; avatar: string | null }[]; answer: Record<string, string> }
  /** A choice or an action in the page an App is drawn in: the three commands in app-bridge-relay.ts, no other. */
  appRenderer: { ask: { method: string; params: unknown; embedderId: number }; answer: unknown }
  /** The question an App's installation or update puts to the person, and taking it down again. */
  appInstallConsent: { ask: { request: AppInstallConsentRequest; options?: { raise?: boolean } }; answer: AppInstallConsentResult }
  appInstallConsentClose: { ask: { requestId: string }; answer: void }
  appNotification: { ask: NotificationRequest; answer: unknown }
  appLink: { ask: AppLink; answer: unknown }
  /** App pages the window draws: their events, and when each ends. */
  appBridge: { ask: PageRequest; answer: unknown }
  /** What an App's installation, permissions and storage change in the window. */
  appPage: { ask: AppWindowRequest; answer: unknown }
  /** The browser tabs beside a session, worked by an Agent. */
  computerPage: { ask: ComputerPageRequest; answer: unknown }
  /** The live picture of a page an Agent or an App works. */
  taskPage: { ask: TaskPageRequest; answer: unknown }
  /** A tab's page, lent to an App whose program runs in the account's process. */
  taskPageLease: { ask: TaskPageLeaseRequest; answer: unknown }
  /** An App program's small window over another program's. */
  appSurface: { ask: AppSurfaceRequest; answer: unknown }
  appIcon: { ask: { base64: string; pixels: number }; answer: AppIconResult }
  scaleImage: { ask: ScaleRequest; answer: ScaledByWindow }
  markPicture: { ask: MarkRequest; answer: MarkedByWindow }
  /** The vault. Which of its questions this is, its schemas say (password-vault/server-delivery.ts). */
  password: { ask: unknown; answer: { result?: unknown; error?: unknown } }
  /** The clipboard, the screen, the system's permissions. */
  deviceActions: { ask: DeviceActionAsk; answer: unknown }
  /** What Gugu's own processes and pages use, for the resource monitor. */
  resourceReadings: { ask: WindowReadingsAsk; answer: WindowReadings | null }
  /** A page drawn in a hidden window, as a picture. */
  pagePicture: { ask: PagePictureAsk; answer: unknown }
  /** The hidden page that sends this account's watched pictures as video (@@@picture-video). */
  pictureSender: { ask: PictureSenderAsk; answer: unknown }
}
export type WindowCapability = keyof WindowCapabilities

type WindowAnswer<K extends WindowCapability> = {
  /** `account` is the one the link names, never one a question says; the link let through only the shown one. */
  answer(ask: WindowCapabilities[K]['ask'], account: string): WindowCapabilities[K]['answer'] | Promise<WindowCapabilities[K]['answer']>
  /** The link to that account's process is lost: what the window holds or does for it ends. `null`: nothing outlives a question. */
  gone: ((account: string) => void) | null
}
export type WindowAnswers = { [K in WindowCapability]: WindowAnswer<K> }
