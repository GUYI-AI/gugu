/**
 * An agent's instructions: what its owner writes for it in the agent's settings. They live in one file on the machine
 * the agent runs on (`<GUGU_HOME>/agent-instructions/<agent>.md`), where every reader is: the session context and each
 * delivery read it there and compare its hash with what the session was told — no request on either path. Another
 * device (the phone) reads and writes it through that machine's own RPC (`agents.readInstructions` /
 * `agents.writeInstructions`); offline, it cannot. A write names the hash it was edited from and is refused when the
 * file changed in between, so two devices never overwrite each other unseen.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { atomicWriteText, resolveGuguHome } from '../state/paths'
import { homePath } from '../state/localData'

/** As the settings page limits it. */
export const AGENT_INSTRUCTIONS_LIMIT = 8000

export interface AgentInstructions {
  text: string
  /** The text's hash; '' = no file (never written). */
  hash: string
}

const NONE: AgentInstructions = { text: '', hash: '' }

export function agentInstructionsPath(agentUserId: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!/^[0-9a-f-]{36}$/i.test(agentUserId)) throw new Error(`agent instructions: ${agentUserId} is not an agent id`)
  return homePath(resolveGuguHome(env), 'agent-instructions', `${agentUserId}.md`)
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')

/** The agent's instructions as they are in its file now. */
export async function readAgentInstructions(agentUserId: string, env: NodeJS.ProcessEnv = process.env): Promise<AgentInstructions> {
  try {
    const text = await readFile(agentInstructionsPath(agentUserId, env), 'utf8')
    return { text, hash: hashOf(text) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return NONE
    throw error
  }
}

export type WriteInstructionsResult = { ok: true; hash: string } | { ok: false; why: 'conflict'; current: AgentInstructions }

const writing = new Map<string, Promise<unknown>>()

/** Writes them when the file is still at `from` (the hash the text was edited from; '' = there was none). */
export function writeAgentInstructions(agentUserId: string, text: string, from: string, env: NodeJS.ProcessEnv = process.env): Promise<WriteInstructionsResult> {
  if (text.length > AGENT_INSTRUCTIONS_LIMIT) throw new Error(`agent instructions: ${text.length} characters, over ${AGENT_INSTRUCTIONS_LIMIT}`)
  // One write at a time per agent: the check and the write are one step.
  const previous = writing.get(agentUserId) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(async (): Promise<WriteInstructionsResult> => {
    const current = await readAgentInstructions(agentUserId, env)
    if (current.hash !== from) return { ok: false, why: 'conflict', current }
    await atomicWriteText(agentInstructionsPath(agentUserId, env), text)
    return { ok: true, hash: hashOf(text) }
  })
  writing.set(agentUserId, next)
  void next.finally(() => { if (writing.get(agentUserId) === next) writing.delete(agentUserId) }).catch(() => {})
  return next
}

/** What a session is told of them; cleared instructions say so, so the session drops what it was told before. */
export function agentInstructionsText({ text, hash }: AgentInstructions, told: string | undefined): string | null {
  const body = text.trim()
  if (body) return body
  // Never written, or emptied before this session heard any: nothing to say.
  if (!hash || !told) return null
  return 'Your owner removed their instructions; follow none from before.'
}

/** The block a session reads them in outside a delivery (its session context; the turn context a save hands over). */
export function agentInstructionsBlock(instructions: AgentInstructions, told: string | undefined): string | null {
  const said = agentInstructionsText(instructions, told)
  return said === null ? null : `<owner_instructions>\n${said}\n</owner_instructions>`
}

// ── What each agent's session has been told ─────────────────────────────────────────────────────────────────────────
/**
 * The hash each agent's session was last given ('' = none). The session context sets it whenever it is read (session
 * start, resume, compaction, a hookless harness's open); a delivery that carried changed instructions sets it once
 * admitted, and so does the first turn that carried pushed ones (`queued`). An agent absent here has had no session
 * context read on this host: its session start will tell it.
 */
const toldHash = new Map<string, string>()
/**
 * Saved instructions handed to the agent's live session for its next turn, whatever starts it (a delivery, or someone
 * typing in the session): the hash, and the digest of the text it was handed. They count as told once a turn carried it.
 */
const queued = new Map<string, { hash: string; sent: string }>()
/** A told hash no file has: its session lost what it was told (`forgetInstructionsTold`), or is still to be told (`recordInstructionsUntold`). */
const LOST = 'lost'

export function recordInstructionsTold(agentUserId: string, hash: string): void {
  toldHash.set(agentUserId, hash)
  // Told by the session context or a delivery: what was handed over before is older, or the same.
  queued.delete(agentUserId)
}

/** The agent's session context is being read: until that succeeds its session has nothing, so a delivery tells the instructions. */
export function recordInstructionsUntold(agentUserId: string): void {
  recordInstructionsTold(agentUserId, LOST)
}

/** The instructions to tell this agent's session with its next delivery, or null when it has them (or none was read). */
export function instructionsToTell(agentUserId: string, current: AgentInstructions): AgentInstructions | null {
  const told = toldHash.get(agentUserId)
  if (told === undefined || told === current.hash || queued.get(agentUserId)?.hash === current.hash) return null
  // Lost, and there were none: still none to tell.
  if (told === LOST && !current.hash) return null
  return current
}

/** Whether a session of this agent holds the instructions as they are now (the settings page's 「已生效」). */
export function instructionsInEffect(agentUserId: string, current: AgentInstructions): boolean {
  return toldHash.get(agentUserId) === current.hash
}

/** The told hash, for `agentInstructionsBlock` (whether there was anything to take back, handed over or not). */
export function instructionsTold(agentUserId: string): string | undefined {
  const told = toldHash.get(agentUserId)
  return queued.get(agentUserId)?.hash || (told === LOST ? undefined : told)
}

/** Whether the agent's session context was read on this host: only then is there a session to hand instructions to. */
export function instructionsSessionKnown(agentUserId: string): boolean {
  return toldHash.has(agentUserId)
}

/** The text whose digest is `sent` was handed to the agent's live session for its next turn (`announceSession` turn context). */
export function recordInstructionsQueued(agentUserId: string, hash: string, sent: string): void {
  queued.set(agentUserId, { hash, sent })
}

/** Whether any agent's handed-over text is among the turn contexts a turn carried (their digests): only then is its agent looked up. */
export function instructionsQueuedIn(sent: readonly string[]): boolean {
  return [...queued.values()].some((pending) => sent.includes(pending.sent))
}

/** A turn of the agent's session carried turn contexts with these digests: the handed-over one among them makes it told. */
export function instructionsCarried(agentUserId: string, sent: readonly string[]): boolean {
  const pending = queued.get(agentUserId)
  if (!pending || !sent.includes(pending.sent)) return false
  queued.delete(agentUserId)
  toldHash.set(agentUserId, pending.hash)
  return true
}

/** A session of this agent lost what it was told (its conversation was compacted without re-reading its context). */
export function forgetInstructionsTold(agentUserId: string): void {
  if (toldHash.has(agentUserId)) toldHash.set(agentUserId, LOST)
}

export function resetInstructionsToldForTests(): void {
  toldHash.clear()
  queued.clear()
}
