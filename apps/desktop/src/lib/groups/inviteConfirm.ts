import { NEW_AGENT, type InvitePolicyAnswer } from '@gugu/core/cloud/groupAdmin'
import { readChatSummary } from '../chatSummariesBridge'
import { currentGroupAdmin } from './groupAdmin'

/**
 * @@@invite-confirm The sandbox rule (sandboxRule.ts, off by default): before an addition leaves a group with both
 * somebody else and an agent that is not sandboxed, the person is asked. The database decides (hooks.invite_policy) and
 * refuses an unconfirmed addition itself; asking first is what lets nothing happen before the answer, one question
 * covering everybody picked. It does not judge an agent being created, so for those this question is the only one. It
 * looks at additions only: nobody already in a group is limited, and links and codes are not asked about.
 */
type InviteAction = 'add' | 'create' | 'agent' | 'bot'
type Confirm = Extract<InvitePolicyAnswer, { answer: 'confirm' }>
export interface InviteQuestion extends Confirm {
  action: InviteAction
  groupName: string
  /** The agent being created starts sandboxed: the question is about those already in the group. */
  sandboxed: boolean
  settle: (agreed: boolean) => void
}

let asked: InviteQuestion | null = null
const listeners = new Set<() => void>()
const show = (next: InviteQuestion | null) => { asked = next; for (const listener of listeners) listener() }
export const shownInviteQuestion = () => asked
export const subscribeInviteQuestion = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** The database's own no (`insufficient_privilege`). Any other failure says nothing about the person, and is thrown. */
function refused(error: unknown): null {
  if ((error as { code?: string }).code !== '42501') throw error
  return null
}

/**
 * One person who cannot be added makes the database refuse the question for everybody picked. Their own addition says
 * why, as with the rule off, and the others still go in: ask about those it does answer for.
 */
async function pickedPolicy(admin: Awaited<ReturnType<typeof currentGroupAdmin>>, chatId: string | null, picked: readonly string[]): Promise<InvitePolicyAnswer> {
  return admin.checkInvitePolicy(chatId, picked).catch(async (error: unknown) => {
    refused(error)
    const each = await Promise.all(picked.map((id) => admin.checkInvitePolicy(chatId, [id]).then(() => id, refused)))
    const addable = each.filter((id) => id !== null)
    return addable.length ? admin.checkInvitePolicy(chatId, addable) : { answer: 'allow' }
  })
}

/**
 * `target`: the group's chat id, or the name of a group not created yet.
 * Null: the person said no, and nothing may be added. Otherwise go on, passing `confirmed` to the addition: false where
 * there was nothing to ask, so a group that changed meanwhile is refused by the database rather than added to unasked.
 */
export async function confirmInvite(target: string | { newGroup: string }, invitees: readonly string[], action: InviteAction, sandboxed = false): Promise<{ confirmed: boolean } | null> {
  if (!invitees.length) return { confirmed: false }
  const chatId = typeof target === 'string' ? target : null
  const admin = await currentGroupAdmin()
  const policy = action === 'add' || action === 'create' ? await pickedPolicy(admin, chatId, invitees) : await admin.checkInvitePolicy(chatId, invitees)
  if (policy.answer === 'allow') return { confirmed: false }
  if (policy.answer !== 'confirm') throw new Error('invite_refused_agent_to_agent')
  // The database counts every new agent as not sandboxed. One that starts sandboxed leaves only those already there.
  if (sandboxed && !policy.ownAgents.length && !policy.othersAgents) return { confirmed: false }
  // A topic's people come from its group: the group is what the question names.
  const groupName = typeof target === 'string' ? String((await admin.info(readChatSummary(target)?.sourceChatId ?? target)).name) : target.newGroup
  asked?.settle(false)
  return new Promise((resolve) => show({
    ...policy, action, groupName, sandboxed,
    settle: (agreed) => { show(null); resolve(agreed ? { confirmed: true } : null) },
  }))
}

/** An agent about to be created in the group, `sandboxed` as picked for it. */
export const confirmNewAgent = (chatId: string, sandboxed = false) => confirmInvite(chatId, [NEW_AGENT], 'agent', sandboxed)
/** A group bot is run by a program outside Gugu: it is never sandboxed. */
export const confirmNewBot = (chatId: string) => confirmInvite(chatId, [NEW_AGENT], 'bot')
