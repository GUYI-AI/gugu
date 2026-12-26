import { describe, expect, it, vi } from 'vitest'
import { PasswordAccountLifetime } from '../../../apps/desktop/electron/password-vault/account-lifetime'

interface Account { ownerId: string }
const get = (lifetime: PasswordAccountLifetime<Account>) => lifetime.use(async value => value)
function fixture() {
  let owner: string | null = 'A'
  const pending = new Map(['A', 'B'].map(id => [id, Promise.withResolvers<Account>()]))
  const entered = new Map(['A', 'B'].map(id => [id, Promise.withResolvers<void>()]))
  const dispose = vi.fn(async (_value: Account) => {})
  const lifetime = new PasswordAccountLifetime<Account>({ currentOwner: async () => owner,
    create: id => { entered.get(id)!.resolve(); return pending.get(id)!.promise }, dispose, unclean() {},
    unavailable: () => new Error('unavailable'),
  })
  return { lifetime, dispose, pending, entered, owner: (id: string | null) => { owner = id } }
}
describe('password vault native account lifetime', () => {
  it('never serves an in-flight A construction to B after an account switch', async () => {
    const f = fixture(), a = get(f.lifetime)
    const rejectedA = expect(a).rejects.toThrow('unavailable')
    await f.entered.get('A')!.promise
    f.owner('B')
    const b = get(f.lifetime); await f.entered.get('B')!.promise
    f.pending.get('A')!.resolve({ ownerId: 'A' }); await rejectedA
    const value = { ownerId: 'B' }; f.pending.get('B')!.resolve(value)
    expect(await b).toBe(value)
    expect(f.dispose).toHaveBeenCalledExactlyOnceWith({ ownerId: 'A' })
    expect(f.lifetime.current).toBe(value)
  })
  it('ends the account opened in between when a slow opening of the one before it comes back', async () => {
    const f = fixture(), a = get(f.lifetime); await f.entered.get('A')!.promise
    f.owner('B'); const b = { ownerId: 'B' }; f.pending.get('B')!.resolve(b); expect(await get(f.lifetime)).toBe(b)
    f.owner('A'); const value = { ownerId: 'A' }; f.pending.get('A')!.resolve(value)
    expect(await a).toBe(value)
    expect(f.dispose).toHaveBeenCalledExactlyOnceWith(b)
    expect(f.lifetime.current).toBe(value)
  })
  it('closure waits for an unpublished A and its disposal while allowing B to finish independently', async () => {
    const f = fixture(), a = get(f.lifetime), disposal = Promise.withResolvers<void>()
    const rejectedA = expect(a).rejects.toThrow('unavailable')
    await f.entered.get('A')!.promise
    f.dispose.mockImplementation(async value => { if (value.ownerId === 'A') await disposal.promise })
    let closed = false
    const closing = f.lifetime.close('A').then(() => { closed = true })
    f.owner('B'); const b = get(f.lifetime); await f.entered.get('B')!.promise
    const value = { ownerId: 'B' }; f.pending.get('B')!.resolve(value)
    expect(await b).toBe(value); expect(closed).toBe(false)
    f.pending.get('A')!.resolve({ ownerId: 'A' })
    await Promise.resolve(); expect(closed).toBe(false)
    disposal.resolve(); await closing; await rejectedA
    expect(f.dispose).toHaveBeenCalledExactlyOnceWith({ ownerId: 'A' })
    expect(f.lifetime.current).toBe(value)
  })
  it.each(['ends', 'fails to end'] as const)('opens anew for an account that was away for a moment, while the one made for it %s', async how => {
    // The account is asked for twice in each call; each answer is given by hand.
    const asked: ((owner: string | null) => void)[] = [], made: Account[] = [], ending = Promise.withResolvers<void>()
    const lifetime = new PasswordAccountLifetime<Account>({ currentOwner: () => new Promise(resolve => { asked.push(resolve) }),
      create: async ownerId => { const value = { ownerId }; made.push(value); return value }, dispose: () => ending.promise, unclean() {}, unavailable: () => new Error('unavailable') })
    const answer = async (owner: string | null) => { await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0)); asked.shift()!(owner); await new Promise(resolve => setImmediate(resolve)) }
    const first = get(lifetime).catch((error: Error) => error.message)
    await answer('A'); await answer(null)                 // made, and signed out meanwhile: it is being ended
    const second = get(lifetime).catch((error: Error) => error.message)
    await answer('A')                                     // signed in again; this call got the one being ended
    how === 'ends' ? ending.resolve() : ending.reject(new Error('not left'))
    expect(await first).toBe('unavailable')
    const answering = setInterval(() => asked.shift()?.('A'), 0)
    await second
    const now = await get(lifetime).catch((error: Error) => error.message); clearInterval(answering)
    expect(made).toHaveLength(2); expect(now).toBe(made[1])
  })
  it('opens anew for an account that was away while it was asked for, though the one in use then failed to end', async () => {
    const made: Account[] = [], unclean = vi.fn(); let answers: (string | null)[] = []
    const lifetime = new PasswordAccountLifetime<Account>({ currentOwner: async () => answers.length ? answers.shift()! : 'A',
      create: async ownerId => { const value = { ownerId }; made.push(value); return value }, dispose: vi.fn(async () => {}).mockRejectedValueOnce(new Error('not left')), unclean, unavailable: () => new Error('unavailable') })
    expect(await get(lifetime)).toBe(made[0])
    answers = ['A', null]
    await expect(get(lifetime)).rejects.toThrow('unavailable')
    expect(unclean).toHaveBeenCalledOnce()
    expect(await get(lifetime)).toBe(made[1])
  })
  it('ends the one just made when the account cannot be told, and keeps the one in use', async () => {
    const made: Account[] = [], dispose = vi.fn(async (_value: Account) => {}); let answers: string[] = ['A', 'lost']
    const lifetime = new PasswordAccountLifetime<Account>({ currentOwner: async () => { const owner = answers.shift() ?? 'A'; if (owner === 'lost') throw new Error('lost'); return owner },
      create: async ownerId => { const value = { ownerId }; made.push(value); return value }, dispose, unclean() {}, unavailable: () => new Error('unavailable') })
    await expect(get(lifetime)).rejects.toThrow('lost')
    expect(dispose).toHaveBeenCalledExactlyOnceWith(made[0])
    expect(await get(lifetime)).toBe(made[1])
    answers = ['A', 'lost']
    await expect(get(lifetime)).rejects.toThrow('lost')
    expect(dispose).toHaveBeenCalledOnce(); expect(await get(lifetime)).toBe(made[1])
  })
  it('does not swallow a failed disposal or forget the A account before a successful retry', async () => {
    const f = fixture(), value = { ownerId: 'A' }
    f.pending.get('A')!.resolve(value); await get(f.lifetime)
    f.dispose.mockRejectedValueOnce(new Error('write still unconfirmed'))
    await expect(f.lifetime.close('A')).rejects.toThrow('write still unconfirmed')
    expect(f.lifetime.current).toBe(value)
    await f.lifetime.close('A')
    expect(f.lifetime.current).toBeUndefined()
    await expect(get(f.lifetime)).rejects.toThrow('unavailable')
    expect(f.dispose).toHaveBeenCalledTimes(2)
  })
  it('revokes admission and waits for an already-running sync write before disposing the account', async () => {
    const entered = Promise.withResolvers<void>(), write = Promise.withResolvers<void>()
    const events: string[] = [], value = { ownerId: 'A' }
    const lifetime = new PasswordAccountLifetime<Account>({ currentOwner: async () => 'A', create: async () => value,
      invalidate: () => { events.push('revoke') }, dispose: async () => { events.push('dispose') }, unclean() {}, unavailable: () => new Error('unavailable') })
    await get(lifetime)
    const operation = lifetime.use(async () => { entered.resolve(); await write.promise; events.push('write-finished') })
    await entered.promise
    const closing = lifetime.close('A')
    expect(events).toEqual(['revoke'])
    await expect(lifetime.use(async () => {})).rejects.toThrow('unavailable')
    write.resolve(); await operation; await closing
    expect(events).toEqual(['revoke', 'write-finished', 'dispose'])
  })
  it('only the asked account is let in, and a switch away and straight back waits for the disposal, never reusing it', async () => {
    const f = fixture(), first = { ownerId: 'A' }, disposal = Promise.withResolvers<void>()
    f.pending.get('A')!.resolve(first); await get(f.lifetime)
    await expect(f.lifetime.use(async () => 'B only', 'B')).rejects.toThrow('unavailable')
    f.dispose.mockImplementationOnce(async () => { await disposal.promise })
    f.owner('B'); const releasing = f.lifetime.release('B')
    f.owner('A'); const second = { ownerId: 'A' }
    f.pending.set('A', Promise.withResolvers<Account>()); f.pending.get('A')!.resolve(second)
    const again = get(f.lifetime)
    await Promise.resolve(); await Promise.resolve()
    disposal.resolve(); await releasing
    expect(await again).toBe(second)
  })
  it('refuses use inside an admitted operation at once (it would deadlock at a switch), and lets the next one in', async () => {
    const f = fixture(); f.pending.get('A')!.resolve({ ownerId: 'A' })
    await expect(f.lifetime.use(async () => f.lifetime.use(async () => 'nested'))).rejects.toThrow('would deadlock')
    await expect(f.lifetime.use(async () => 'after')).resolves.toBe('after')
  })
})
