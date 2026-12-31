import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPhoneAgentCloud } from './phone-agent-cloud.mjs'
import { createPhonePreparation } from './phone-agent-network.mjs'

const ownerId = '68a158dd-1832-4671-ac02-ebde330d3d7a'
const jwt = (claims, signature = 'one') => `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`
const now = Math.floor(Date.now() / 1000)
const claims = { sub: ownerId, iat: now, exp: now + 3600 }
const config = { ownerId, supabaseUrl: 'https://phone-host.invalid', supabaseAnonKey: 'public-anon', accessToken: jwt(claims), refreshToken: 'old-private-refresh' }
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

test('the explicit native debug allowance admits only the emulator host and loopback HTTP endpoints', async () => {
  for (const supabaseUrl of ['http://10.0.2.2:57741', 'http://127.0.0.1:57741']) {
    assert.throws(() => createPhoneAgentCloud({ ...config, supabaseUrl }, () => undefined), /HTTPS/)
    const cloud = createPhoneAgentCloud({ ...config, supabaseUrl, allowLocalHttp: true }, () => undefined)
    await cloud.close()
  }
  for (const supabaseUrl of ['http://example.com', 'http://10.0.2.2.example.com', 'http://10.0.2.2/?token=secret', 'http://user@127.0.0.1']) {
    assert.throws(() => createPhoneAgentCloud({ ...config, supabaseUrl, allowLocalHttp: true }, () => undefined), /HTTPS/)
  }
})

test('a real preparation fetch records its leaf operation and DNS cause without exposing credentials', async () => {
  let issues = 0
  const failures = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    if (++issues === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('private URL and token'), { code: 'ENOTFOUND' }) })
    return response({ session_id: 'issued' })
  }, { onRequestFailure: value => failures.push(value) })
  try {
    await cloud.start()
    const prepare = createPhonePreparation({ signal: new AbortController().signal, run: cloud.prepareRequest })
    await assert.rejects(prepare(() => cloud.modelAccess({ action: 'issue' })), error => error.category === 'dns')
    assert.equal(issues, 1)
    assert.deepEqual(failures, [{ operation: 'model-access.issue', phase: 'preparing', category: 'dns', code: 'ENOTFOUND', retryable: true }])
    assert.doesNotMatch(JSON.stringify(failures), /private|https|token/)
  } finally { await cloud.close() }
})

test('a reset while reading the preparation response body is a preparation failure', async () => {
  let issues = 0
  const failures = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    if (++issues === 1) return new Response(new ReadableStream({ start(controller) {
      controller.error(Object.assign(new Error('private response details'), { code: 'ECONNRESET' }))
    } }))
    return response({ session_id: 'issued' })
  }, { onRequestFailure: value => failures.push(value) })
  try {
    await cloud.start()
    const prepare = createPhonePreparation({ signal: new AbortController().signal, run: cloud.prepareRequest })
    await assert.rejects(prepare(() => cloud.modelAccess({ action: 'issue' })), error => error.category === 'connection_reset')
    assert.equal(issues, 1)
    assert.equal(failures[0].operation, 'model-access.issue')
    assert.equal(failures[0].category, 'connection_reset')
  } finally { await cloud.close() }
})

test('a model renewal timer does not inherit the expired preparation deadline', async () => {
  let later
  let renewSignal
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url, options) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    renewSignal = options.signal
    return response({})
  })
  try {
    await cloud.start()
    await cloud.prepareRequest(() => {
      later = new Promise((resolve, reject) => setTimeout(() => cloud.modelAccess({ action: 'renew' }).then(resolve, reject), 30))
    }, { signal: AbortSignal.timeout(5), deadline: Date.now() + 5 })
    await later
    assert.equal(renewSignal.aborted, false)
  } finally { await cloud.close() }
})

test('one refresh authority accepts a same-second rotation and never reuses the retired refresh token', async () => {
  const events = []
  const calls = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const next = { access_token: jwt(claims, 'two'), refresh_token: 'new-private-refresh', expires_at: claims.exp, user: { id: ownerId } }
  const cloud = createPhoneAgentCloud(config, (session) => { events.push(session) }, async (url, options) => {
    calls.push([String(url), options])
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    if (String(url).includes('grant_type=refresh_token')) { await gate; return response(next) }
    throw new Error('unexpected network request')
  })
  try {
    await cloud.start()
    const one = cloud.session(config.refreshToken)
    const two = cloud.session(config.refreshToken)
    release()
    const result = await Promise.all([one, two])
    assert.equal(calls.filter(([url]) => url.includes('grant_type')).length, 1)
    assert.equal(result[0].access_token, next.access_token)
    assert.equal(result[1].refresh_token, next.refresh_token)
    assert.equal((await cloud.session(config.refreshToken)).refresh_token, next.refresh_token)
    assert.equal(calls.filter(([url]) => url.includes('grant_type')).length, 1)
    await cloud.configure(config)
    assert.equal((await cloud.session()).access_token, next.access_token)
    assert.equal(events.at(-1).refresh_token, next.refresh_token)
  } finally { await cloud.close() }
})

test('a token belonging to another owner is refused before any network call', async () => {
  let requests = 0
  const cloud = createPhoneAgentCloud({ ...config, accessToken: jwt({ ...claims, sub: '2c2ff4bc-1a13-4418-bbdb-7320e16f758b' }) }, () => undefined, async () => { requests++; throw new Error('must not fetch') })
  try { await assert.rejects(cloud.start(), /does not belong/); assert.equal(requests, 0) } finally { await cloud.close() }
})

test('logout uses the newest token, freezes refresh, and returns the full retired session', async () => {
  let logoutBearer
  const newest = jwt(claims, 'newest')
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url, options) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    if (String(url).includes('grant_type')) return response({ access_token: newest, refresh_token: 'rotated', expires_at: claims.exp, user: { id: ownerId } })
    if (String(url).includes('/logout?scope=local')) { logoutBearer = options.headers.Authorization; return response({}) }
    throw new Error('unexpected network request')
  })
  try {
    await cloud.start(); await cloud.session(config.refreshToken)
    const session = await cloud.signOut()
    assert.equal(logoutBearer, `Bearer ${newest}`)
    assert.equal(session.refresh_token, 'rotated')
    await assert.rejects(cloud.token(), /paused/)
  } finally { await cloud.close() }
})

test('an expired saved access token is recovered through its refresh token before owner verification', async () => {
  const urls = []
  const cloud = createPhoneAgentCloud({ ...config, accessToken: jwt({ ...claims, exp: now - 1 }) }, () => undefined, async (url) => {
    urls.push(String(url))
    return response({ access_token: jwt(claims, 'fresh'), refresh_token: 'fresh-refresh', expires_at: claims.exp, user: { id: ownerId } })
  })
  try {
    const session = await cloud.start()
    assert.equal(session.refresh_token, 'fresh-refresh')
    assert.equal(urls.length, 1)
    assert.match(urls[0], /grant_type=refresh_token/)
  } finally { await cloud.close() }
})

test('a permanent GoTrue refusal preserves its original code and never keeps retrying the dead token', async () => {
  let refreshes = 0
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    refreshes++
    return response({ error_code: 'refresh_token_already_used', msg: 'Refresh Token has already been used' }, 400)
  })
  try {
    await cloud.start()
    await assert.rejects(cloud.session(config.refreshToken), (error) => error.code === 'refresh_token_already_used' && error.status === 400 && error.permanent === true)
    await assert.rejects(cloud.token(), (error) => error.code === 'refresh_token_already_used')
    assert.equal(refreshes, 1)
  } finally { await cloud.close() }
})

test('a temporary auth service failure retains the session and a later refresh can recover it', async () => {
  let refreshes = 0
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'test', capabilities: ['platform_models'] })
    if (++refreshes === 1) return response({ message: 'temporary auth outage' }, 503)
    return response({ access_token: jwt(claims, 'recovered'), refresh_token: 'recovered-refresh', expires_at: claims.exp, user: { id: ownerId } })
  })
  try {
    await cloud.start()
    await assert.rejects(cloud.session(config.refreshToken), (error) => error.status === 503 && error.permanent === false)
    assert.equal((await cloud.session(config.refreshToken)).refresh_token, 'recovered-refresh')
  } finally { await cloud.close() }
})

test('a phone clock 4 h 17 min fast refreshes the owner token once, not on every request (GoTrue’s expires_at is the backend’s clock)', async (t) => {
  const SERVER = Date.parse('2026-11-16T12:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now: SERVER + (4 * 60 + 17) * 60_000 })
  const issued = { sub: ownerId, iat: SERVER / 1000, exp: SERVER / 1000 + 3600 }
  let refreshes = 0
  const dated = (data) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json', date: new Date(SERVER).toUTCString() } })
  const cloud = createPhoneAgentCloud({ ...config, accessToken: jwt(issued) }, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return dated({ id: ownerId })
    if (String(url).includes('grant_type=refresh_token')) {
      refreshes += 1
      return dated({ access_token: jwt(issued, `r${refreshes}`), refresh_token: `rotated-${refreshes}`, expires_in: 3600, expires_at: issued.exp, user: { id: ownerId } })
    }
    throw new Error('unexpected network request')
  })
  try {
    await cloud.start()
    await cloud.token()
    await cloud.token()
    assert.ok(refreshes <= 1, `refreshed ${refreshes} times`)
    assert.ok((await cloud.session()).expires_at * 1000 > Date.now() + 3_000_000, 'the session handed on is on this phone’s clock')
  } finally { await cloud.close() }
})

test('only the exact native publication refusal carries its own code', async () => {
  const denial = 'native_conversation_publication_denied'
  const errors = [{ code: '42501', message: denial }, { code: '42501', message: 'other' }, { code: '500', message: denial }]
  const cloud = createPhoneAgentCloud(config, () => undefined, async url =>
    String(url).endsWith('/auth/v1/user') ? response({ id: ownerId }) : response(errors.shift(), 403))
  try {
    await cloud.start()
    const publish = () => cloud.rpc('chat', 'publish_native_conversation_message', {})
    await assert.rejects(publish, { code: denial })
    await assert.rejects(publish, error => !error.code)
    await assert.rejects(publish, error => !error.code)
  } finally { await cloud.close() }
})

test('model access waits for the installation to offer official models, and asks nothing otherwise', async () => {
  const asked = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    asked.push(new URL(String(url)).pathname)
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) return response({ release: 'community', capabilities: [] })
    return response({ session_id: 'issued' })
  })
  try {
    await cloud.start()
    await assert.rejects(cloud.modelAccess({ action: 'catalog' }), error => error.code === 'platform_models_unavailable')
    await assert.rejects(cloud.modelAccess({ action: 'catalog' }), error => error.code === 'platform_models_unavailable')
    assert.equal(asked.filter(path => path === '/rest/v1/rpc/capabilities').length, 1)
    assert.equal(asked.filter(path => path.includes('model-access')).length, 0)
  } finally { await cloud.close() }
})

test('an older WebView verification finishing last cannot commit its session', async () => {
  const started = Promise.withResolvers()
  const checked = Promise.withResolvers()
  const accepted = []
  let reads = 0
  const cloud = createPhoneAgentCloud(config, value => accepted.push(value.refresh_token), async url => {
    assert.ok(String(url).endsWith('/auth/v1/user'))
    if (++reads === 2) { started.resolve(); await checked.promise }
    return response({ id: ownerId })
  })
  const next = n => ({ ...config, accessToken: jwt({ ...claims, iat: now + n }), refreshToken: 'rotation-' + n })
  try {
    await cloud.start()
    let latest = 1
    const first = cloud.configure(next(1), () => latest === 1)
    await started.promise
    latest = 2
    await cloud.configure(next(2), () => latest === 2)
    checked.resolve()
    await first
    assert.equal(accepted.length, 2)
    assert.equal((await cloud.session()).refresh_token, 'rotation-2')
  } finally { checked.resolve(); await cloud.close() }
})

test('a running host stops leasing when the installation retires phone agents, and goes on when the name is gone', async () => {
  const sent = []
  let named = ['platform_models'], unreadable = false
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (String(url).endsWith('/rest/v1/rpc/capabilities')) {
      if (unreadable) throw new Error('offline')
      return response({ release: 'test', capabilities: named })
    }
    if (String(url).includes('model-access')) sent.push(JSON.parse(init.body).action)
    return response({})
  })
  const retired = action => assert.rejects(cloud.modelAccess({ action }), error => error.code === 'phone_agents_stopped')
  try {
    await cloud.start()
    await cloud.modelAccess({ action: 'issue' })
    named = ['platform_models', 'phone_agents_stopped']
    for (const action of ['renew', 'issue']) await retired(action)
    for (const action of ['catalog', 'checkpoint', 'revoke']) await cloud.modelAccess({ action })
    unreadable = true
    await retired('issue')
    unreadable = false
    named = ['platform_models']
    await cloud.modelAccess({ action: 'issue' })
    // Where neither is named, a read that fails leaves the answer in hand standing.
    unreadable = true
    await cloud.modelAccess({ action: 'renew' })
    assert.deepEqual(sent, ['issue', 'catalog', 'checkpoint', 'revoke', 'issue', 'renew'])
  } finally { await cloud.close() }
})
