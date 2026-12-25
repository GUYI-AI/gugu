/** The execution boundary deliberately carries no credentials or assistant
 * identity. Imported operations retain their original UUID and request hash. */
export type ConnectionEffect = {
  operationId: string
  requestHash: string
  revision: string
  resourceKey: string
  deviceId: string
  operation: 'remove' | 'save' | 'enable' | 'disable' | 'prepared' | 'error'
  data: Record<string, unknown>
  admissionId?: string
  validationError?: string
}
export type ConnectionEffectReceipt = { state: 'started' | 'applied' | 'refused'; requestHash: string; admissionId: string; errorCode?: string; authorityMode?: 'owner'; authorityEpoch?: string }
export type ConnectionEffectLedger = Partial<Record<string, ConnectionEffectReceipt>>

export class ConnectionEffectRefused extends Error {
  constructor(readonly code: string, options?: ErrorOptions) { super(code, options); this.name = 'ConnectionEffectRefused' }
}

/** An interrupted effect that this device does not show. */
export const CONNECTION_EFFECT_NOT_OBSERVED = 'CONNECTION_EFFECT_NOT_OBSERVED'

/** A response lost after an effect must retry only its acknowledgement. A crash
 * between starting and recording the outcome is settled by observation, never replay. */
export function createConnectionOperationApplication(input: {
  deviceId: string
  assertCurrent(): void | Promise<void>
  authorityEpoch?(): string | undefined
  load(): Promise<ConnectionEffectLedger>
  save(ledger: ConnectionEffectLedger): Promise<void>
  admit(effect: ConnectionEffect): Promise<string | null>
  apply(effect: ConnectionEffect): Promise<void>
  /** Whether this device shows the effect now. Throws when it cannot tell. */
  observe(effect: ConnectionEffect): Promise<boolean>
  acknowledge(effect: ConnectionEffect, admissionId: string, errorCode: string | null): Promise<void>
  /** Records the observed outcome of an operation the server already holds as CONNECTION_OUTCOME_UNKNOWN. */
  settle(effect: ConnectionEffect, admissionId: string, errorCode: string | null): Promise<void>
}) {
  let tail: Promise<unknown> = Promise.resolve()
  // @@@interrupted-by-observation - an effect cut off between "started" and its result is never run again: by now the
  // user may have connected the account again or chosen another default. What this device shows is its outcome.
  async function observed(effect: ConnectionEffect, admissionId: string, ledger: ConnectionEffectLedger,
    authority: Pick<ConnectionEffectReceipt, 'authorityMode' | 'authorityEpoch'>, report: (errorCode: string | null) => Promise<void>) {
    let inEffect: boolean
    try { inEffect = await input.observe(effect) } catch (error) {
      await report('CONNECTION_OUTCOME_UNKNOWN')
      throw new ConnectionEffectRefused('CONNECTION_OUTCOME_UNKNOWN', { cause: error })
    }
    await input.assertCurrent()
    ledger[effect.operationId] = inEffect
      ? { state: 'applied', requestHash: effect.requestHash, admissionId, ...authority }
      : { state: 'refused', requestHash: effect.requestHash, admissionId, errorCode: CONNECTION_EFFECT_NOT_OBSERVED, ...authority }
    await input.save(ledger)
    await input.assertCurrent()
    await report(inEffect ? null : CONNECTION_EFFECT_NOT_OBSERVED)
  }
  const authorityOf = (receipt: ConnectionEffectReceipt | undefined) =>
    receipt?.authorityMode ? { authorityMode: receipt.authorityMode, authorityEpoch: receipt.authorityEpoch } : {}
  async function execute(effect: ConnectionEffect) {
    await input.assertCurrent()
    if (effect.deviceId !== input.deviceId) throw new ConnectionEffectRefused('CONNECTION_DEVICE_MISMATCH')
    const ledger = await input.load()
    const receipt = ledger[effect.operationId]
    if (receipt && receipt.requestHash !== effect.requestHash) throw new ConnectionEffectRefused('CONNECTION_OPERATION_REUSED')
    if (receipt?.state === 'started' || !receipt && effect.admissionId) {
      const admissionId = receipt?.admissionId ?? effect.admissionId!
      await observed(effect, admissionId, ledger, authorityOf(receipt), errorCode => input.acknowledge(effect, admissionId, errorCode))
      return
    }
    if (receipt) {
      await input.acknowledge(effect, receipt.admissionId, receipt.state === 'applied' ? null : receipt.errorCode!)
      return
    }
    const admissionId = await input.admit(effect)
    if (!admissionId) return
    await input.assertCurrent()
    const authorityEpoch = input.authorityEpoch?.(),authority = authorityEpoch === undefined ? {} : { authorityMode: 'owner' as const,authorityEpoch }
    ledger[effect.operationId] = { state: 'started', requestHash: effect.requestHash, admissionId,...authority }
    await input.save(ledger)
    await input.assertCurrent()
    try {
      await input.apply(effect)
      await input.assertCurrent()
    } catch (error) {
      if (!(error instanceof ConnectionEffectRefused)) {
        // "started" stays recorded until the observed outcome replaces it.
        await input.assertCurrent()
        await observed(effect, admissionId, ledger, authority, errorCode => input.acknowledge(effect, admissionId, errorCode))
        return
      }
      ledger[effect.operationId] = { state: 'refused', requestHash: effect.requestHash, admissionId, errorCode: error.code,...authority }
      await input.save(ledger)
      await input.assertCurrent()
      await input.acknowledge(effect, admissionId, error.code)
      return
    }
    ledger[effect.operationId] = { state: 'applied', requestHash: effect.requestHash, admissionId,...authority }
    await input.save(ledger)
    await input.assertCurrent()
    await input.acknowledge(effect, admissionId, null)
  }
  async function settle(effect: ConnectionEffect) {
    await input.assertCurrent()
    if (effect.deviceId !== input.deviceId) throw new ConnectionEffectRefused('CONNECTION_DEVICE_MISMATCH')
    if (!effect.admissionId) throw new ConnectionEffectRefused('CONNECTION_OUTCOME_UNKNOWN')
    const ledger = await input.load()
    const receipt = ledger[effect.operationId]
    if (receipt && receipt.requestHash !== effect.requestHash) throw new ConnectionEffectRefused('CONNECTION_OPERATION_REUSED')
    const admissionId = effect.admissionId
    await observed(effect, admissionId, ledger, authorityOf(receipt), errorCode => input.settle(effect, admissionId, errorCode))
  }
  function serial(run: () => Promise<void>): Promise<void> {
    const result = tail.catch(() => undefined).then(run)
    tail = result
    return result
  }
  return {
    apply: (effect: ConnectionEffect) => serial(() => execute(effect)),
    /** An operation the server holds as CONNECTION_OUTCOME_UNKNOWN (reported by a build that did not observe). */
    settle: (effect: ConnectionEffect) => serial(() => settle(effect)),
  }
}
