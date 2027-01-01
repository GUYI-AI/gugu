/** The renderer sees names and opaque choices only. No path, device credential or conversation body. */
export type HandoffChoice = { id: string; revision: string; action: 'return' | 'delete' | 'upload' }
export type HandoffResult = Pick<HandoffChoice, 'id' | 'action'> & { state: 'done' | 'failed'; error?: string }
export type HandoffSources = {
  agents: { id: string; name: string; revision: string; can_upload: boolean; can_remove: boolean }[]
  files: { id: string; name: string; revision: string }[]
}
export type Contribution = {
  accountId: string
  deviceId: string
  memberId: string
  teamId: string
  memberRevision: number
  agentRevision: number
  operationId: string
  agentId: string
  action: 'return' | 'delete'
}
export type ContributionResult = 'done' | 'failed' | 'too_large' | 'empty' | 'sensitive' | 'stale'
