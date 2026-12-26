// @vitest-environment jsdom
// A switch between two accounts on one computer: what the one before read (its Apps, connections, settings, projects) is
// not the next one's, and what the page reads as the next one arrives is answered by that one's process.
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
import { followRendererSession, onAccountChange, queryClient, replica } from '../../../../apps/desktop/src/lib/replica'
import { createAccountProcessHostBridge } from '../../../../apps/desktop/src/lib/session/account-process-host-bridge'
import { decodeHostWsMessage, encodeHostWsMessage } from '../../../../apps/desktop/src/session/shared/lib/ipc/host-ws-protocol'
import type { AccountProcessHome } from '../../../../apps/desktop/shared/account-process-mode'
import * as connections from '../../../../apps/desktop/src/components/connections/connection-replicas'
import * as skills from '../../../../apps/desktop/src/session/renderer/features/apps/installed/use-skill-library'
import * as market from '../../../../apps/desktop/src/session/renderer/features/apps/market-replicas'
import { installedApps, marketUpdates } from '../../../../apps/desktop/src/session/renderer/features/apps/installed-apps'
import { appSettingsModel } from '../../../../apps/desktop/src/session/renderer/features/settings/app-settings-client'
import { agentConfigImportHomes, agentHome } from '../../../../apps/desktop/src/session/renderer/features/settings/subscriptions/ensure-agent-home'
import { agentIcons } from '../../../../apps/desktop/src/session/renderer/lib/stores/agent-replicas'
import { connectorInstall, runConnectorInstall } from '../../../../apps/desktop/src/session/renderer/features/apps/panel/connector-installs'
import { pickedGroups, pickGroups } from '../../../../apps/desktop/src/components/settings/data-import/terminal-configuration-provider'

vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))

const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear() })
const signIn = (id: string) => followRendererSession('SIGNED_IN', id)
const session = (id: string): Session => ({ access_token: `access-${id}`, refresh_token: `refresh-${id}`, token_type: 'bearer', expires_in: 3600,
  user: { id, aud: 'authenticated', role: 'authenticated', email: `${id}@example.test`, user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session)

type AnyModel = { name: string; key(...args: unknown[]): readonly unknown[] | null }
const ownerOf = (model: unknown) => { const it = model as AnyModel; return [it.name, it.key('local', 'x')?.[1]] }

it('keeps what an account has under that account, and what is the same for every account once for the computer', () => {
  signIn('account-a')
  const own = [installedApps, marketUpdates, connections.integrationStatuses, connections.configuredConnections, connections.integrationAccounts,
    connections.integrationAccountChecks, skills.librarySkills, skills.libraryAppSkills, skills.libraryProjects, skills.projectSkills, skills.projectMcp,
    skills.skillFile, market.appSettings, market.appAgentTools, market.appAgentSkills, market.appDataBytes, market.appAgentStatus, appSettingsModel,
    agentHome, agentConfigImportHomes]
  for (const model of own) expect(ownerOf(model)).toEqual([(model as unknown as AnyModel).name, 'account-a'])
  // The public market, the connector list and the icons that ship with the app: a switch does not read them again.
  for (const model of [agentIcons, connections.integrationsCatalog, market.marketShelf, market.marketListing])
    expect(ownerOf(model)).toEqual([(model as unknown as AnyModel).name, 'device'])
})

it('shows none of the Apps of the account before', () => {
  signIn('account-a')
  installedApps.set(['local'], { extensions: [], invalid: [], dock: ['board'] } as never)
  expect(installedApps.peekValue('local')?.dock).toEqual(['board'])
  signIn('account-b')
  expect(installedApps.peek('local').state).toBe('unknown')
})

it('answers what is read as the next account arrives from that account\'s process', async () => {
  const a = session('account-a'), b = session('account-b')
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}), getUser: async (token: string) => ({ data: { user: token === b.access_token ? b.user : a.user }, error: null }),
    refreshSession: async () => ({ data: { session: a }, error: null }), restoreSession: async () => ({ data: { session: b }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }),
    hydrateUser: async (user: User) => ({ id: user.id, email: user.email!, nickname: user.id, bio: null, accountKind: 'personal' }),
    publishSession: (event, next) => followRendererSession(event, next?.user.id ?? null),
    writeMirror: async () => {}, clearMirror: async () => {}, loadPersistedSession: async () => {},
    getPersistedSessionState: () => ({ bootCandidate: null, warning: null }), commitPersistedSession: async () => {}, clearPersistedSession: async () => {},
    subscribeResume: () => () => {},
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  let home: AccountProcessHome | null = null
  const homeListeners = new Set<() => void>()
  const serve = (accountId: string, deviceId: string) => { home = { accountId, deviceId, down: false }; homeListeners.forEach(listener => listener()) }
  const { bridge, client } = createAccountProcessHostBridge({
    window: { invoke: async () => 'window', eventSend: () => {}, eventOn: () => () => {}, getPathForFile: () => '', requestWirePort: async () => {} } as never,
    home: { home: () => home, subscribe: listener => { homeListeners.add(listener); return () => { homeListeners.delete(listener) } } },
    signedIn: { account: () => coordinator.getSnapshot().session?.user.id ?? null, subscribe: coordinator.subscribe },
    openPipe: deviceId => async ({ onFrame }) => ({ close: () => {}, send: frame => {
      const message = decodeHostWsMessage(frame) as { t: string; id?: number }
      if (message.t === 'invoke') queueMicrotask(() => onFrame(encodeHostWsMessage({ t: 'result', id: message.id!, ok: true, value: deviceId })))
    } }),
    messages: () => ({}), deliverPortToPage: () => {},
  })
  stops.push(() => client.close())
  const model = replica({ name: 'test-read-on-arrival', scope: 'account', networkMode: 'always', fresh: Infinity, read: () => bridge.invoke('skillLibrary.list') })
  await coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), a)
  serve('account-a', 'process of a')
  await expect(model.fetch()).resolves.toBe('process of a')

  const arrival: Promise<unknown>[] = []
  stops.push(onAccountChange(() => { const read = model.fetch(); read.catch(() => undefined); arrival.push(read) }))
  await coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), b)
  await new Promise(resolve => setTimeout(resolve, 20))
  serve('account-b', 'process of b')
  expect(arrival).toHaveLength(1)
  await expect(arrival[0]).resolves.toBe('process of b')
  expect(model.peekValue()).toBe('process of b')
})

it('leaves a connector install that failed, and the ticks of an import, with the account they were made in', async () => {
  signIn('account-a')
  pickGroups(null, 'claude', ['hooks'])
  let fail!: (error: Error) => void
  const run = runConnectorInstall('local', 'server', () => new Promise((_, reject) => { fail = reject }), String)
  signIn('account-b')
  // The process that ran it left with the switch.
  fail(new Error('connection lost')); await run
  expect(connectorInstall('local', 'server')).toBeUndefined()
  expect(pickedGroups(null, 'claude', ['settings', 'hooks'])).toEqual(['settings'])
  signIn('account-a')
  expect(pickedGroups(null, 'claude', ['settings', 'hooks'])).toEqual(['hooks'])
})
