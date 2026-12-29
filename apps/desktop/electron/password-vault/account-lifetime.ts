import { AsyncLocalStorage } from 'node:async_hooks'
interface Ports<T> {
  currentOwner(): Promise<string | null>
  create(ownerId: string): Promise<T>
  invalidate?(value: T): void
  dispose(value: T): Promise<void>
  /** An account was left and its disposal failed. Not told of one that is closed for good: `close` throws that. */
  unclean(error: unknown): void
  unavailable(): Error
}

/** Native per-owner construction and disposal. In particular, B must never
 * receive the result of an A construction which was already in flight. */
export class PasswordAccountLifetime<T extends { ownerId: string }> {
  private readonly creating = new Map<string, Promise<T>>()
  private readonly disposing = new WeakMap<T, Promise<void>>()
  private readonly operations = new WeakMap<T, Set<Promise<unknown>>>()
  /** Every value whose disposal began, however it went. */
  private readonly ended = new WeakSet<T>()
  private readonly closedOwners = new Set<string>()
  current: T | undefined
  /** Set while an operation admitted by `use` runs: `use` inside it is refused (see there). */
  private readonly inside = new AsyncLocalStorage<true>()

  constructor(private readonly ports: Ports<T>) {}
  isClosing(ownerId: string): boolean { return this.closedOwners.has(ownerId) }

  /**
   * The one way in: the current account's value for one operation, which that value's disposal waits for (and refuses
   * once it began). `owner`: only for that account, refused for any other.
   */
  async use<R>(operation: (value: T) => Promise<R>, owner?: string): Promise<R> {
    // @@@vault-use-not-nested - ❌ `use` inside an operation: at an account switch its `get` waits for the disposal, and
    // the disposal waits for the outer operation — a deadlock. Thrown here at once, never left to a switch to find.
    if (this.inside.getStore()) throw new Error('PasswordAccountLifetime.use inside an admitted operation would deadlock at an account switch')
    const value = await this.get()
    if (owner !== undefined && value.ownerId !== owner) throw this.ports.unavailable()
    return this.run(value, () => this.inside.run(true, () => operation(value)))
  }

  private async get(): Promise<T> {
    const ownerId = await this.ports.currentOwner()
    if (!ownerId || this.isClosing(ownerId)) throw this.ports.unavailable()
    // One being disposed (a switch away and straight back): its disposal ends first, ❌ handed out again.
    const leaving = this.current && this.disposing.get(this.current)
    if (leaving) await leaving.catch(() => undefined)
    if (this.current && this.current.ownerId !== ownerId) await this.leave(this.current)
    const pending = this.current?.ownerId === ownerId ? Promise.resolve(this.current) : this.creating.get(ownerId) ?? this.ports.create(ownerId)
    if (this.current?.ownerId !== ownerId) this.creating.set(ownerId, pending)
    try {
      const value = await pending
      let actual: string | null
      try { actual = await this.ports.currentOwner() }
      catch (error) {
        // Nobody is known to be signed in. ❌ the one just made left behind, open and held by no one: no other could be opened.
        if (this.current !== value) await this.leave(value)
        throw error
      }
      if (value.ownerId !== ownerId || actual !== ownerId || this.isClosing(ownerId)) {
        if (this.isClosing(value.ownerId)) await this.dispose(value)
        else if (actual !== value.ownerId) await this.leave(value)
        throw this.ports.unavailable()
      }
      // The account was away for a moment and another call ended this one: ❌ made current, it would never open again.
      if (!this.ended.has(value)) return await this.publish(value)
      await this.disposing.get(value)?.catch(() => undefined)
    } finally { if (this.creating.get(ownerId) === pending) this.creating.delete(ownerId) }
    return this.get()
  }

  /** Another account's may have been made current while this one was opening: ❌ written over, open and held by no one. */
  private async publish(value: T): Promise<T> {
    const other = this.current
    this.current = value
    if (other && other !== value) await this.leave(other)
    return value
  }

  private dispose(value: T): Promise<void> {
    const existing = this.disposing.get(value)
    if (existing) return existing
    this.ended.add(value)
    const pending = (async () => {
      // Revoke first so an operation waiting for a person can settle. Waiting
      // for its promise before revocation would deadlock account cleanup.
      this.ports.invalidate?.(value)
      await Promise.allSettled([...(this.operations.get(value) ?? [])])
      await this.ports.dispose(value)
      if (this.current === value) this.current = undefined
    })()
    this.disposing.set(value, pending)
    void pending.catch(() => { if (this.disposing.get(value) === pending) this.disposing.delete(value) })
    return pending
  }

  /** Disposed, and forgotten even when that failed: ❌ kept, the account would get this ended one when it comes back. The
   * failure is noted, not thrown at the next account. An account closed for good after that finds nothing open here: its
   * vault is closed and its keys are gone, whatever failed around it. */
  private async leave(value: T): Promise<void> {
    try { await this.dispose(value) }
    catch (error) { this.ports.unclean(error); if (this.current === value) this.current = undefined }
  }

  private async run<R>(value: T, operation: () => Promise<R>): Promise<R> {
    if (await this.ports.currentOwner() !== value.ownerId || this.current !== value || this.isClosing(value.ownerId) || this.disposing.has(value)) throw this.ports.unavailable()
    const pending = Promise.resolve().then(() => {
      if (this.isClosing(value.ownerId) || this.disposing.has(value)) throw this.ports.unavailable()
      return operation()
    })
    const jobs = this.operations.get(value) ?? new Set<Promise<unknown>>()
    jobs.add(pending); this.operations.set(value, jobs)
    try { return await pending }
    finally { jobs.delete(pending) }
  }

  /** `owner` is the account now: another account's open value is disposed, its account is not closed (it may come back). */
  async release(owner: string | null): Promise<void> {
    if (this.current && this.current.ownerId !== owner) await this.leave(this.current)
  }

  async close(ownerId: string): Promise<void> {
    this.closedOwners.add(ownerId)
    if (this.current?.ownerId === ownerId) await this.dispose(this.current)
    const pending = this.creating.get(ownerId)
    if (pending) {
      const value = await pending.catch(() => null)
      if (value?.ownerId === ownerId) await this.dispose(value)
    }
  }
}
