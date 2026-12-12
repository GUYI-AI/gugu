// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import type { Root } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderEntryRoot } from '@/lib/renderer-entry-root'
import { publishSelfIdentity } from '@/lib/selfIdentityBridge'
import { publishRendererSession } from '@/lib/sessionPublication'
import { useAuth } from '@/store/auth'
import { ConversationCreditNotice } from '@/components/chat/ConversationCreditNotice'
import liveAccount from '../../../fixtures/billing/credit-v2-account.json'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Only the WebSocket transport is replaced. The real spending subscription, HTTP
// clients, balance/quota readers and spending derivation stay on the entry path.
vi.mock('@/lib/realtimeChannel', () => ({
  subscribePrivateUserEventBus: vi.fn((userId, eventName) => ({ userId, eventName, listenerId: 1 })),
  unsubscribePrivateUserEventBus: vi.fn(),
}))

// Shape captured from authenticated post-switch RPC responses. Only wallet values
// vary per test identity; the real HTTP reader, active-version gate and hook remain.
const wallet = new Map([['account-a', '0.99900000'], ['account-b', '0.50000000']])
const sent: { path: string; authorization: string | null; version: string | null; profile: string | null; body: unknown }[] = []
let container: HTMLDivElement
let root: Root | undefined
function signedIn(userId: string) {
  publishRendererSession('SIGNED_IN', { access_token: `entry-token-${userId}`, user: { id: userId } } as Session)
  publishSelfIdentity({ userId, displayName: userId, guguNumber: null })
}
function AuthProbe() {
  return <output data-auth-context="">{useAuth().user?.id ?? 'no-provider'}</output>
}
async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  sent.length = 0
  publishSelfIdentity(null)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const headers = new Headers(init?.headers)
    const authorization = headers.get('Authorization')
    sent.push({
      path: url.pathname,
      authorization,
      version: headers.get('x-gugu-credit-unit-version'),
      profile: headers.get('Content-Profile'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })
    const userId = authorization?.replace('Bearer entry-token-', '') ?? ''
    let data: unknown
    if (url.pathname === '/rest/v1/rpc/current_membership_v2') {
      data = liveAccount.membership.map(row => ({ ...row, balance_credits: wallet.get(userId) }))
    } else if (url.pathname === '/rest/v1/rpc/current_quota_windows_v2') data = liveAccount.quota
    else throw Error(`Unexpected entry request: ${url.pathname}`)
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  act(() => { root?.unmount(); publishSelfIdentity(null); publishRendererSession('SIGNED_OUT', null) })
  root = undefined
  container.remove()
  vi.unstubAllGlobals()
})

it('reads authenticated balance in the independent session entry without an AuthProvider or a replaced spending hook', async () => {
  signedIn('account-a')
  await act(async () => {
    root = renderEntryRoot('session-embedded', container, createElement(Fragment, null,
      createElement(AuthProbe), createElement(ConversationCreditNotice, { modelOptionId: 'platform:test' })))
  })
  await settle()
  expect(container.querySelector('[data-auth-context]')?.textContent).toBe('no-provider')
  expect(container.querySelector('[role="status"]')?.textContent).toBe('剩 1 积分 充值')
  const creditPaths = ['/rest/v1/rpc/current_membership_v2', '/rest/v1/rpc/current_quota_windows_v2']
  const pathsFor = (account: string) => sent
    .filter(request => request.authorization === `Bearer entry-token-${account}`)
    .map(request => request.path)
  expect(pathsFor('account-a'), 'account-a RPC paths').toEqual(expect.arrayContaining(creditPaths))

  await act(async () => { signedIn('account-b') })
  await settle()
  expect(container.querySelector('[role="status"]')?.textContent).toBe('剩 0.5 积分 充值')
  expect(pathsFor('account-b').sort(), 'account-b RPC paths').toEqual(creditPaths)
  const paths = sent.map(request => request.path)
  expect(paths).not.toContain('/rest/v1/user_credits')
  expect(paths).not.toContain('/rest/v1/rpc/current_quota_windows')
  for (const [index, request] of sent.entries()) {
    const label = `request #${index + 1} ${request.path} (${request.authorization})`
    expect(request.version, `${label} version`).toBe('2')
    expect(request.profile, `${label} profile`).toBe('billing')
    expect(request.body, `${label} body`).toEqual({})
  }

  await act(async () => { publishRendererSession('SIGNED_OUT', null); publishSelfIdentity(null) })
  expect(container.querySelector('[role="status"]')).toBeNull()
})

it('does not read personal billing or offer personal recharge for a team identity in the independent entry', async () => {
  publishRendererSession('SIGNED_IN', { access_token: 'synthetic-team-entry-token', user: { id: 'team-principal' } } as Session)
  publishSelfIdentity({ userId: 'team-principal', displayName: '林晓', guguNumber: null, accountKind: 'team_member' })
  await act(async () => {
    root = renderEntryRoot('session-embedded', container, createElement(ConversationCreditNotice, { modelOptionId: 'platform:test' }))
  })
  await settle()
  expect(sent).toHaveLength(0)
  expect(container.querySelector('[role="status"],button')).toBeNull()
})
