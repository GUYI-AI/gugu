import { guguLinkScheme, type OpenTarget } from '@gugu/core/shared/ui/guguLink'
import { openLinkWith } from '../../session/shared/extensions/open-link'
import { openLinkTarget, type LinkSource } from '../../lib/guguLinks'
import { resourceChatIdOf } from '../../session/shared/extensions/app-files-core'
import { readCachedDevices } from '../../store/devicesCache'
import { directoryRows, listedSession, liveDeviceSessions } from '../../session/renderer/lib/remote-sessions/session-directory'
import type { AppHostAction, AppHostActionResult } from '../../session/shared/extensions/host-actions'
import { platform } from '../../platform'
import { isWorkspace, workspaceSession } from '../../session/shared/extensions/app-runtime-protocol'
import { fetchInstalledApps, PHONE_HOST } from '../../session/renderer/features/apps/installed-apps'
import { frames, sendPlatform } from './phoneHostState'
import { OPENING_LINK_TTL_MS, openingLinks, takeOpeningLinks } from './phoneChatFiles'

/** The phone App host's links (phoneAppHost.ts): the gugu link scheme of this build, and opening a link on the phone. */
declare const __GUGU_TIER__: string
export const phoneLinkScheme = () => guguLinkScheme({ tier: typeof __GUGU_TIER__ === 'undefined' ? undefined : __GUGU_TIER__, devLaunch: false })

/**
 * Host facts and transports only; target parsing and opening order are shared with main. `asker`: an App page's link,
 * handed to the window as that page's own action (where it is drawn), as main does for a desktop page.
 */
export async function openPhoneLink(target: string | OpenTarget, source?: Pick<LinkSource, 'message'>, asker?: (action: AppHostAction) => Promise<AppHostActionResult>) {
  // No App store on the web: no Apps there (a fact of the platform, not a list unread).
  const installed = platform.capabilities.mobileApps ? await fetchInstalledApps(PHONE_HOST) : null
  return openLinkWith({
    installed: () => (installed ? installed.manifests.map((manifest) => ({ manifest })) : []),
    isEnabled: (id) => installed?.isEnabled(id) === true,
    withheld: (id) => installed?.withheld(id)?.message,
    locale: () => document.documentElement.lang,
    resourceChat: async (chatId) => { const { token, userId } = await sendPlatform.account(); return resourceChatIdOf(token, chatId, userId) },
    sessionProject: async (sessionId) => { const listed = listedSession(readCachedDevices(), liveDeviceSessions(), sessionId); return 'row' in listed ? listed.row.session.projectId : null },
    // The phone's session directory carries each row's agent: the same lookup the DM header does (useAgentSessionRow).
    agentSession: async (agentId) => {
      const row = directoryRows(readCachedDevices(), liveDeviceSessions()).find(({ session }) => session.agent?.userId === agentId)
      return row ? { sessionId: row.session.conversationId, deviceId: row.deviceId } : null
    },
    reveal: async ({ sessionId, tabKind }) => {
      const listed = listedSession(readCachedDevices(), liveDeviceSessions(), sessionId)
      if (!('row' in listed)) throw new Error('Session is not in your task list')
      const { APP_SHOW_SESSION_EVENT } = await import('../../session/shared/extensions/app-runtime-protocol')
      window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { ...listed.row, tabKind } }))
    },
    openApp: async (appId, tab, chatId) => {
      const opened = await openLinkTarget({ kind: 'app', extensionId: appId, tab, path: '', query: {}, place: chatId ? { chat: chatId } : null })
      if (!opened) throw new Error('The App did not open')
      return opened
    },
    openResource: async (resource) => {
      if (!asker) return openLinkTarget(resource, source)
      const opened = await asker({ kind: 'openLinkTarget', target: resource, ...(source ? { source } : {}) })
      if (opened && typeof opened === 'object' && 'navigated' in opened) throw new Error('Unexpected navigation response')
      return opened
    },
    bringUp: async ({ sessionId }) => {
      const listed = listedSession(readCachedDevices(), liveDeviceSessions(), sessionId)
      if (!('row' in listed)) throw new Error('Session is not in your task list')
      const { APP_SHOW_SESSION_EVENT } = await import('../../session/shared/extensions/app-runtime-protocol')
      window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: listed.row }))
    },
    deliver: (appId, event, opened) => {
      const place = opened === 'own' ? null : opened
      const sessionId = place && isWorkspace(place) ? workspaceSession(place) : null
      openingLinks.push({ extensionId: appId, event, chatId: place && 'chat' in place ? place.chat : null, itemId: null, ...(sessionId ? { sessionId } : {}), expiresAt: Date.now() + OPENING_LINK_TTL_MS })
      for (const frame of frames.values()) for (const waiting of takeOpeningLinks(frame.binding)) frame.deliver(waiting)
    },
  }, target)
}
