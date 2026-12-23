/**
 * What the product shell asks of an edition in the renderer, grouped by surface: login, account, settings, me,
 * directory, usage, links, shell. The shell asks by capability and never which edition it is.
 */
export interface RendererEdition {
  /** Which edition this is, for diagnostics only. ❌ Do not branch on it. */
  readonly id: string
}
