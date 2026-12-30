import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPhonePreparation, phoneRequestFailure, phoneRequestOperation, phonePreparationFailureText } from './phone-agent-network.mjs'
import { phoneText } from './phone-text.mjs'

test('preparation makes one attempt under its deadline; a cancelled task fails with the cancellation', async () => {
  let calls = 0
  const failure = new TypeError('fetch failed')
  await assert.rejects(createPhonePreparation({ signal: new AbortController().signal })(async () => { calls++; throw failure }), error => error === failure)
  assert.equal(calls, 1)
  let scope
  assert.equal(await createPhonePreparation({ signal: new AbortController().signal, budgetMs: 1000, run: (action, given) => { scope = given; return action() } })(async () => 'ready'), 'ready')
  assert.ok(scope.deadline <= Date.now() + 1000 && !scope.signal.aborted)
  const controller = new AbortController()
  const cancelled = createPhonePreparation({ signal: controller.signal })
  await assert.rejects(cancelled(async () => { controller.abort(Object.assign(new Error('cancelled'), { cancelled: true })); throw failure }), error => error.cancelled === true)
})

test('request labels include the operation but never identifiers, URLs or tokens', () => {
  assert.equal(phoneRequestOperation('https://private.invalid/auth/v1/token?grant_type=refresh_token'), 'auth.refresh')
  assert.equal(phoneRequestOperation('https://private.invalid/functions/v1/model-access?secret=bad', { body: JSON.stringify({ action: 'issue', token: 'bad' }) }), 'model-access.issue')
  assert.equal(phoneRequestOperation('https://private.invalid/rest/v1/users?select=private&token=bad'), 'table.users')
  assert.equal(phoneRequestOperation('https://private.invalid/rest/v1/rpc/set_agent_runtime_state'), 'rpc.set_agent_runtime_state')
  assert.equal(phoneRequestFailure(new AggregateError([Object.assign(new Error('private'), { code: 'ECONNRESET' })])).category, 'connection_reset')
  assert.equal(phonePreparationFailureText(new TypeError('fetch failed')), phoneText().preparationFailed.network)
})

test('nested transport codes take priority in traversal order, even with cyclic causes', () => {
  const error = new AggregateError([{ code: 'ECONNRESET' }], 'Request failed', {
    cause: { code: 'ETIMEDOUT' },
  })
  error.cause.cause = error
  assert.deepEqual(phoneRequestFailure(error, 403), { category: 'timeout', code: 'ETIMEDOUT', retryable: true })
})

test('preclassified errors keep only the allowed fields and an explicit retry flag', () => {
  const error = { category: 'quota', code: 'unrecognized', status: 429, retryAt: Infinity, retryable: 1, detail: 'private' }
  assert.deepEqual(phoneRequestFailure(error, 503), { category: 'quota', status: 429, retryable: false })
})
