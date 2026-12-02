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

test('a real preparation fetch records its leaf operation and DNS cause, then retries without exposing credentials', async () => {
  let issues = 0
  const failures = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (++issues === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('private URL and token'), { code: 'ENOTFOUND' }) })
    return response({ session_id: 'issued' })
  }, { onRequestFailure: value => failures.push(value) })
  try {
    await cloud.start()
    const prepare = createPhonePreparation({ signal: new AbortController().signal, retryDelayMs: 0, run: cloud.prepareRequest })
    assert.equal((await prepare('model-access.issue', () => cloud.modelAccess({ action: 'issue' }))).session_id, 'issued')
    assert.equal(issues, 2)
    assert.deepEqual(failures, [{ operation: 'model-access.issue', phase: 'preparing', category: 'dns', code: 'ENOTFOUND', retryable: true }])
    assert.doesNotMatch(JSON.stringify(failures), /private|https|token/)
  } finally { await cloud.close() }
})

test('a reset while reading the preparation response body retries the same request', async () => {
  let issues = 0
  const failures = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    if (++issues === 1) return new Response(new ReadableStream({ start(controller) {
      controller.error(Object.assign(new Error('private response details'), { code: 'ECONNRESET' }))
    } }))
    return response({ session_id: 'issued' })
  }, { onRequestFailure: value => failures.push(value) })
  try {
    await cloud.start()
    const prepare = createPhonePreparation({ signal: new AbortController().signal, retryDelayMs: 0, run: cloud.prepareRequest })
    assert.equal((await prepare('model-access.issue', () => cloud.modelAccess({ action: 'issue' }))).session_id, 'issued')
    assert.equal(issues, 2)
    assert.equal(failures[0].operation, 'model-access.issue')
    assert.equal(failures[0].category, 'connection_reset')
  } finally { await cloud.close() }
})

test('a model renewal timer does not inherit the expired preparation deadline', async () => {
  let later
  let renewSignal
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url, options) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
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

test('configure keeps the owner and endpoint fixed and ignores delayed session inputs', async () => {
  const calls = []
  const sessions = []
  const cloud = createPhoneAgentCloud(config, (session) => { sessions.push(session) }, async (url, init) => {
    calls.push(String(url))
    assert.match(init.headers.Authorization, /^Bearer /)
    return response({ id: ownerId })
  })
  try {
    await cloud.start()
    await assert.rejects(cloud.configure({ ...config, ownerId: 'other-owner' }), /cannot change account or endpoint/)
    await assert.rejects(cloud.configure({ ...config, supabaseUrl: 'https://other-phone-fixture.invalid' }), /cannot change account or endpoint/)
    await cloud.configure({ ...config, accessToken: jwt(claims, 'old-same-second') })
    await cloud.configure({ ...config, accessToken: jwt({ ...claims, iat: claims.iat - 1 }, 'older') })
    assert.equal(await cloud.token(), config.accessToken)
    assert.equal(calls.length, 1)
    assert.equal(sessions.length, 1)

    const next = jwt({ ...claims, iat: claims.iat + 1 }, 'newer')
    await cloud.configure({ ...config, accessToken: next })
    assert.equal(await cloud.token(), next)
    assert.equal(calls.length, 2)
    assert.equal(sessions.at(-1).access_token, next)
  } finally { await cloud.close() }
})

test('a failed sign-out resumes the current session', async () => {
  const calls = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url, init) => {
    const address = new URL(url)
    calls.push([address.pathname, address.search])
    if (address.pathname === '/auth/v1/user') return response({ id: ownerId })
    assert.equal(init.method, 'POST')
    return response({ error_code: 'fixture_unavailable', message: 'try again' }, 503)
  })
  try {
    await cloud.start()
    await assert.rejects(cloud.signOut(), (error) => error.status === 503 && error.code === 'fixture_unavailable')
    assert.equal(await cloud.token(), config.accessToken)
    assert.deepEqual(calls, [['/auth/v1/user', ''], ['/auth/v1/logout', '?scope=local']])
  } finally { await cloud.close() }
})

test('includes a measured retry window in safe runtime rate-limit diagnostics', async () => {
  const failures = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    return new Response(JSON.stringify({ error: 'fixture service message', reason: 'fixture_quota' }), {
      status: 429, headers: { 'Content-Type': 'application/json', 'retry-after': '7' },
    })
  }, { onRequestFailure: (value) => failures.push(value) })
  try {
    await cloud.start()
    const before = Date.now()
    await assert.rejects(cloud.modelAccess({ action: 'issue' }), (error) => error.status === 429 && error.code === 'fixture_quota')
    assert.equal(failures.length, 1)
    const [{ retryAt, ...fields }] = failures
    assert.deepEqual(fields, {
      operation: 'model-access.issue', phase: 'runtime', category: 'quota', status: 429, retryable: false,
    })
    assert.ok(retryAt >= before + 7_000 && retryAt <= Date.now() + 7_000)
    assert.doesNotMatch(JSON.stringify(failures), /fixture service message|fixture_quota|phone-host/)
  } finally { await cloud.close() }
})
