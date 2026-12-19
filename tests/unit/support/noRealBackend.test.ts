import { expect, it } from 'vitest'

// @@@no-real-backend (tests/support/no-real-backend.ts): what a unit test's request to the backend gets.
const backend = () => process.env.GUGU_SUPABASE_URL!.replace(/\/$/, '')
const refused = () => (globalThis as { __guguWorkerFiles?: { refused: Error[] } }).__guguWorkerFiles!.refused

it('answers the reads stores make on their own with no rows', async () => {
  const rows = await fetch(`${backend()}/rest/v1/contact_groups?select=*`)
  expect(rows.status).toBe(200)
  expect(await rows.json()).toEqual([])
  const one = await fetch(`${backend()}/rest/v1/user_settings?select=*`, { headers: { accept: 'application/vnd.pgrst.object+json' } })
  expect(one.status).toBe(406)
  expect((await one.json()).code).toBe('PGRST116')
  const pending = await fetch(`${backend()}/functions/v1/attachments/pending`, { method: 'POST', body: '{}' })
  expect(await pending.json()).toEqual({ uploads: [] })
})

it('refuses anything else at once, naming the request and this file, and fails the test after it', async () => {
  const started = Date.now()
  const answer = await fetch(`${backend()}/rest/v1/rpc/send_message`, { method: 'POST', body: '{}' })
  expect(answer.status).toBe(400)
  expect((await answer.json()).message).toMatch(/real request to the Supabase backend: POST \/rest\/v1\/rpc\/send_message\..*noRealBackend\.test\.ts/)
  expect(Date.now() - started).toBeLessThan(1000)
  // A write is never answered for a test: it is the refusal the test fails on afterwards (taken back here, after checking it).
  expect(refused()).toHaveLength(1)
  refused().length = 0
})
