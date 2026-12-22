// An agent's instructions: the file on its machine, and what its session has been told of them.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  agentInstructionsBlock, instructionsCarried, instructionsInEffect, instructionsTold, instructionsToTell, readAgentInstructions,
  recordInstructionsQueued, recordInstructionsTold, resetInstructionsToldForTests, writeAgentInstructions,
} from '@gugu/core/local/agent/agentInstructions'

const AGENT = '00000000-0000-4000-8000-0000000000c1'

describe('agent instructions', () => {
  let env: NodeJS.ProcessEnv
  beforeEach(async () => { env = { GUGU_HOME: await mkdtemp(join(tmpdir(), 'gugu-agent-instructions-')) }; resetInstructionsToldForTests() })
  afterEach(async () => { await rm(env.GUGU_HOME!, { recursive: true, force: true }) })

  it('writes at the hash it was edited from, and refuses a write from an older one', async () => {
    expect(await readAgentInstructions(AGENT, env)).toEqual({ text: '', hash: '' })
    const first = await writeAgentInstructions(AGENT, 'Answer in French.', '', env)
    if (!first.ok) throw new Error('first write refused')
    const stale = await writeAgentInstructions(AGENT, 'Answer in German.', '', env)
    expect(stale).toEqual({ ok: false, why: 'conflict', current: { text: 'Answer in French.', hash: first.hash } })
    expect((await writeAgentInstructions(AGENT, 'Answer in German.', first.hash, env)).ok).toBe(true)
    expect((await readAgentInstructions(AGENT, env)).text).toBe('Answer in German.')
  })

  it('emptied instructions are taken back only from a session that was told some', () => {
    const emptied = { text: '', hash: 'h-empty' }
    expect(agentInstructionsBlock(emptied, undefined)).toBeNull()
    expect(agentInstructionsBlock(emptied, 'h-before')).toContain('Your owner removed their instructions')
    expect(agentInstructionsBlock({ text: ' Be brief. ', hash: 'h' }, undefined)).toBe('<owner_instructions>\nBe brief.\n</owner_instructions>')
  })

  it('handed to the live session, they are not told again by a delivery, and are in effect once a turn carried them', () => {
    const now = { text: 'Answer in French.', hash: 'h-fr' }
    recordInstructionsTold(AGENT, '')
    const block = agentInstructionsBlock(now, instructionsTold(AGENT))!
    recordInstructionsQueued(AGENT, now.hash, block)
    expect({ tell: instructionsToTell(AGENT, now), inEffect: instructionsInEffect(AGENT, now) }).toEqual({ tell: null, inEffect: false })
    expect(instructionsCarried(AGENT, ['Say hi.'])).toBe(false)
    expect(instructionsCarried(AGENT, [`${block}`, 'Say hi.'])).toBe(true)
    expect(instructionsInEffect(AGENT, now)).toBe(true)
  })

  it('emptied while handed over and not yet carried: the next block takes them back', () => {
    recordInstructionsTold(AGENT, '')
    recordInstructionsQueued(AGENT, 'h-fr', '<owner_instructions>\nAnswer in French.\n</owner_instructions>')
    expect(agentInstructionsBlock({ text: '', hash: 'h-empty' }, instructionsTold(AGENT))).toContain('Your owner removed their instructions')
  })
})
