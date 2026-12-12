/** A pause belongs to one human and one renderer document, never a timer. */
export class IdentityMigrationPause {
  private paused: { owner: string; document: number; ready: Promise<void> } | null = null

  constructor(private readonly host: {
    owner(): string | null
    pause(owner: string): Promise<void>
    settle(): Promise<void>
    resume(owner: string): Promise<void>
  }) {}

  async prepare(owner: string, document: number): Promise<void> {
    if (this.paused || this.host.owner() !== owner) throw new Error('Account identity migration owner changed')
    const paused = { owner, document, ready: Promise.resolve() }
    this.paused = paused
    paused.ready = Promise.resolve().then(async () => {
      try {
        await this.host.pause(owner)
        if (this.host.owner() !== owner) throw new Error('Account identity migration owner changed')
        await this.host.settle()
        if (this.host.owner() !== owner) throw new Error('Account identity migration owner changed')
      } catch (error) {
        if (this.paused === paused) this.paused = null
        await this.host.resume(owner)
        throw error
      }
    })
    await paused.ready
  }

  async finish(owner: string): Promise<void> {
    const paused = this.paused
    if (!paused || paused.owner !== owner) return
    await paused.ready.catch(() => undefined)
    if (this.paused !== paused || this.host.owner() !== owner) return
    this.paused = null
    await this.host.resume(owner)
  }

  async reconnected(owner: string | null, document: number): Promise<void> {
    const paused = this.paused
    if (!paused) return
    // An ordinary account switch already tears down the old lifecycle. It must
    // never resume sessions for the outgoing human under another person's auth.
    if (owner !== paused.owner) { this.paused = null; return }
    if (document !== paused.document) await this.finish(owner)
  }
}
