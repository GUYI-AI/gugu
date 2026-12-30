import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { VaultError, type VaultKeyProtector } from './contracts'

/** This run of Gugu: tries in two of them are tries before and after a restart. */
const RUN = randomUUID()
const TRIES = 3, APART_MS = 10 * 60_000
/** The page, the list and the sync ask at once: that is one try. */
const TOGETHER_MS = 5_000
const notedSchema = z.strictObject({ since: z.number(), last: z.number(), run: z.string(), restarted: z.boolean(), tries: z.number().int() })

/**
 * How often one key did not open, over restarts. A key store can fail for a while and open the same key later, and giving a
 * key up cannot be taken back: only one that failed three times, over ten minutes and across a restart counts as `lost`.
 * One time that it opens, and all of it is forgotten. In its own file: an older Gugu takes a field that it does not know in
 * `sync-device.json` for damage.
 */
export class KeyTries {
  #noted?: z.infer<typeof notedSchema> | null
  /** The last try of this run did not open it. */
  #failing = false
  #queue: Promise<unknown> = Promise.resolve()
  constructor(private readonly file: string) {}
  /** `open` is one try. ❌ counted: a key store that is not there at all, which could not keep a new key either. */
  async count<T>(open: () => Promise<T>): Promise<T> {
    let value: T
    try { value = await open() }
    catch (error) {
      this.#failing = error instanceof VaultError && ['CANNOT_UNLOCK', 'DATA_DAMAGED'].includes(error.code)
      if (this.#failing) await this.note(noted => {
        const now = Date.now()
        if (noted && (noted.restarted || noted.run === RUN) && noted.since <= now && now - noted.last < TOGETHER_MS) return noted
        return noted && noted.since <= now ? { ...noted, last: now, restarted: noted.restarted || noted.run !== RUN, tries: noted.tries + 1 } : { since: now, last: now, run: RUN, restarted: false, tries: 1 }
      })
      throw error
    }
    await this.forget()
    return value
  }
  /** The key is another one from now on. */
  forget(): Promise<void> { this.#failing = false; return this.note(() => null) }
  /** `keys` for a store that keeps one key: each time it is opened is a try, and a new one begins with none. What else
   * `keys` can do, or cannot, stays as it is. */
  watch(keys: VaultKeyProtector): VaultKeyProtector {
    return { ...keys, unwrap: (wrapped, binding) => this.count(() => keys.unwrap(wrapped, binding)),
      wrap: async (key, binding) => { const wrapped = await keys.wrap(key, binding); await this.forget(); return wrapped } }
  }
  /** Asked right after a try: that one failed as well, and for the key alone. */
  async lost(): Promise<boolean> {
    const noted = await this.serial(() => this.read())
    return this.#failing && !!noted && noted.restarted && noted.tries >= TRIES && noted.last - noted.since >= APART_MS
  }
  private serial<T>(work: () => Promise<T>): Promise<T> { const next = this.#queue.then(work); this.#queue = next.catch(() => undefined); return next }
  private async read() {
    if (this.#noted === undefined) this.#noted = await readFile(this.file, 'utf8').then(text => notedSchema.parse(JSON.parse(text)), () => null).catch(() => null)
    return this.#noted
  }
  /** ❌ thrown when it cannot be written: this run still knows, and the way out comes later at worst. */
  private note(change: (noted: z.infer<typeof notedSchema> | null) => z.infer<typeof notedSchema> | null): Promise<void> {
    return this.serial(async () => {
      const before = await this.read(), noted = this.#noted = change(before)
      if (noted === before) return
      if (!noted) { if (before) await rm(this.file, { force: true }); return }
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
      const temporary = `${this.file}.${randomUUID()}.tmp`
      await writeFile(temporary, JSON.stringify(noted), { mode: 0o600 }); await rename(temporary, this.file)
    }).catch(() => undefined)
  }
}
