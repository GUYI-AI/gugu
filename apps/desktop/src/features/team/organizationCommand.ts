import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notify } from '@/lib/notices'
import { refreshTag } from '@/lib/replica'
import { TeamApiError } from '../../session/shared/team/errors'
import { orderedDepartments } from '../../session/shared/team/departmentMemberships'
import { departmentSubtree, type BranchCard } from '../../session/shared/team/organizationTree'
import type { Assignment, Department, DepartmentTree } from '../../session/shared/team/organization'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { useTeamApi } from './context'
import { teamErrorCopy } from './copy'
import { useTeamCommandKey } from './operations'
import { TEAM } from './replicas'

/** What the server refuses because the organization is no longer the one on screen: read it again before anything else. */
const STALE = new Set(['version_conflict', 'workspace_selection_changed', 'workspace_multiple_units_disabled', 'workspace_unit_unavailable',
  'workspace_member_unavailable', 'workspace_leader_not_active_team_member'])

/** One change at a time against the organization revision on screen. Answers what the server returned, or nothing when it was refused. */
export function useOrganizationCommand({ context, revision }: { context: CurrentTeamContext; revision: number }) {
  const { t } = useTranslation('team'), key = useTeamCommandKey()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function run<Input, Result extends { team_id: string }>(input: Input, send: (input: Input, revision: number, requestId: string) => Promise<Result>,
    done: string): Promise<Result | undefined> {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await send(input, revision, key([revision, input]))
      if (result.team_id !== context.team_id) throw new TeamApiError('team_identity_required')
      notify({ title: done, tier: 'success' })
      await refreshTag(TEAM)
      return result
    } catch (cause) {
      setError(teamErrorCopy(cause, t))
      if (cause instanceof TeamApiError && STALE.has(cause.code)) await refreshTag(TEAM)
    } finally { setBusy(false) }
  }
  return { busy, error, setError, run }
}

/** Puts people in and out of departments. */
export function useDepartmentAssignment(at: { context: CurrentTeamContext; revision: number }) {
  const api = useTeamApi(), { run, ...state } = useOrganizationCommand(at)
  return { ...state, assign: async (payload: Assignment, done: string) => await run(payload, api.assignMembers, done) !== undefined }
}

export type DepartmentTarget = { context: CurrentTeamContext; tree: DepartmentTree; card: BranchCard }
/** Only the super administrator touches the top level, unless the team lets every administrator. */
export const canChangeTopLevel = (context: CurrentTeamContext, tree: DepartmentTree) => context.role === 'superadmin' || tree.settings.admins_create_root_units
export function canManageCard({ context, tree, card }: DepartmentTarget) {
  return context.role !== 'member' && (card.kind === 'department' || card.kind === 'root' && canChangeTopLevel(context, tree))
}

export function useDepartmentChange({ context, tree }: Pick<DepartmentTarget, 'context' | 'tree'>) {
  const { t } = useTranslation('team'), api = useTeamApi()
  const { run, ...state } = useOrganizationCommand({ context, revision: tree.organization_revision })
  const nameOf = (id: string | null) => tree.nodes.find(node => node.id === id)?.name ?? context.team_name
  return { ...state,
    create: (parentId: string | null, name: string) => run({ action: 'department.create' as const, payload: { name, parent_id: parentId } },
      api.changeDepartment, t('departmentCreated', { name, parent: nameOf(parentId) })),
    rename: (unit: Department, name: string) => run({ action: 'department.rename' as const, payload: { unit_id: unit.id, name } },
      api.changeDepartment, t('departmentRenamed', { name })),
    move: (unit: Department, parentId: string | null) => run({ action: 'department.move' as const, payload: { unit_id: unit.id, parent_id: parentId } },
      api.changeDepartment, t('departmentMovedUnder', { name: unit.name, parent: nameOf(parentId) })),
    remove: (unit: Department) => run({ action: 'department.delete' as const, payload: { unit_id: unit.id,
      reassign: { member_unit_id: unit.parent_id, agent_unit_id: unit.parent_id, child_parent_id: unit.parent_id } } },
    api.changeDepartment, t('departmentDeleted', { name: unit.name })),
    setLeader: (unit: Department, leader: { id: string; name: string } | null) => run({ action: 'department.set_leader' as const,
      payload: { unit_id: unit.id, leader_member_id: leader?.id ?? null } }, api.changeDepartment,
    leader ? t('departmentLeaderSet', { person: leader.name, name: unit.name }) : t('departmentLeaderCleared', { name: unit.name })),
  }
}

/** Where a department can go: everywhere but where it is and under itself. */
export function departmentDestinations({ context, tree }: Pick<DepartmentTarget, 'context' | 'tree'>, unit: Department, topLevel: string) {
  const own = departmentSubtree(tree.nodes, unit.id)
  return [
    ...(unit.parent_id !== null && canChangeTopLevel(context, tree) ? [{ id: null, name: topLevel, depth: 0 }] : []),
    ...orderedDepartments(tree.nodes).filter(({ node }) => !own.has(node.id) && node.id !== unit.parent_id)
      .map(({ node, depth }) => ({ id: node.id, name: node.name, depth })),
  ]
}
