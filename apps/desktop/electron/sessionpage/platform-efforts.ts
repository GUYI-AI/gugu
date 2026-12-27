import type { IssuedModelAccess } from '../model-access'

const ASTRA = 'gpt-6.3-astra'

async function installed(model: string): Promise<boolean> {
  const { installedBinary, installedPersistentModel } = await import('../session/main/core/agents/installed-effort')
  return installedPersistentModel(model, await installedBinary('codex'))
}

type Row = {
  id: string
  alias?: string
  codexPersistent?: true
  reasoningEfforts: readonly string[] | null
}

/** Catalog, including discovery, and the issued ticket use the same intersection. */
export async function platformEffortRows<T extends Row>(
  provider: string, protocol: string, rows: readonly T[], supports = installed,
): Promise<readonly T[]> {
  if (provider !== 'codex' || protocol !== 'openai-responses') return rows
  const approved = (row: T) => row.codexPersistent && row.id === ASTRA && (row.alias ?? row.id) === ASTRA
  if (!rows.some(approved) || !await supports(ASTRA)) return rows
  return rows.map(row => approved(row) && row.reasoningEfforts
    ? { ...row, reasoningEfforts: [...row.reasoningEfforts, 'persistent'] }
    : row)
}

/** A fresh ticket also governs resume. Never carry an approval over from the picker or an earlier ticket. */
export async function platformTicketEfforts(provider: string, access: IssuedModelAccess, supports = installed) {
  const switchableModels = await platformEffortRows(provider, access.protocol, access.switchableModels, supports)
  if (switchableModels === access.switchableModels) return access
  const active = switchableModels.find(row => row.id === access.modelId && row.alias === access.model)
  const reasoningEfforts = access.reasoningEfforts && active?.reasoningEfforts?.includes('persistent')
    ? [...access.reasoningEfforts, 'persistent'] : access.reasoningEfforts
  return { ...access, switchableModels, reasoningEfforts }
}

/** The terminal starts and resumes from the recorded pick, independently of ACP. */
export function codexTerminalEffort(
  picked: string | undefined, ticket: { accessSessionId: string | null; reasoningEfforts: readonly string[] | null },
): string | undefined {
  if (ticket.accessSessionId && picked === 'persistent' && !ticket.reasoningEfforts?.includes(picked)) return undefined
  return picked
}
