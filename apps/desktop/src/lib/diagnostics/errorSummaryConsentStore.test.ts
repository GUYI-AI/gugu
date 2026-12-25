import { expect, it } from 'vitest'
import { createErrorSummaryConsentStore } from '../../../shared/error-summary-consent'

function store(saved: { value: unknown } = { value: null }) {
  let scope: string | undefined = 'anonymous'
  const account = 'a'.repeat(64)
  const made = createErrorSummaryConsentStore({
    eligible: true, scope: () => scope,
    read: () => saved.value, save: (record) => { saved.value = structuredClone(record) },
    changed: () => {}, withdraw: () => {},
  })
  return { made, saved, signIn: (id = account) => { scope = id; made.signedIn() }, signOut: () => { scope = 'anonymous' } }
}

it('a box unticked on the sign-in page stays off for the account that signs in', () => {
  const { made, signIn } = store()
  made.set('denied', 'anonymous')
  signIn()
  expect(made.snapshot().decision).toBe('denied')
})

it('it is carried once: turned back on in settings, it stays on after the next sign-in', () => {
  const { made, signIn, signOut } = store()
  made.set('denied', 'anonymous')
  signIn()
  made.set('allowed', made.snapshot().context)
  signOut()
  signIn()
  expect(made.snapshot().decision).toBe('allowed')
})

it('nothing is carried when the box was left ticked, and an unticking survives a restart before sign-in', () => {
  const first = store()
  first.made.set('denied', 'anonymous')
  first.made.set('allowed', 'anonymous')
  first.signIn()
  expect(first.made.snapshot().decision).toBe('allowed')

  const before = store()
  before.made.set('denied', 'anonymous')
  const after = store(before.saved)
  after.signIn()
  expect(after.made.snapshot().decision).toBe('denied')
})

it('the box is ticked again once carried, so the next account never sees it off while its reporting is on', () => {
  const { made, signIn, signOut } = store()
  made.set('denied', 'anonymous')
  signIn()
  signOut()
  expect(made.snapshot().decision).toBe('allowed')
  signIn('b'.repeat(64))
  expect(made.snapshot().decision).toBe('allowed')
  signOut()
  signIn()
  expect(made.snapshot().decision).toBe('denied')
})
