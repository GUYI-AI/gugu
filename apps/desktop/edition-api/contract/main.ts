/** What the product asks of an edition in the Electron main process. */
export interface MainEdition {
  /** Which edition this is, for diagnostics only. ❌ Do not branch on it. */
  readonly id: string
}
