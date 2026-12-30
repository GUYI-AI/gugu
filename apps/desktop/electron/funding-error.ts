/** A ticket call refused because of who is paying. `reason_code` is the service's own word for why, when it gave one. */
export class FundingError extends Error {
  constructor(readonly code: string, readonly reason_code?: string) {
    super('Model access was refused')
    this.name = 'FundingError'
  }
}
