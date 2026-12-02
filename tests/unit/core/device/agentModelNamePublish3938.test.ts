// #3938 The model an agent runs travels on its presence write (`p_model_name`): the host publishes it with the
// reading, a write that says nothing about it (null) changes nothing the cloud holds, and '' clears it.
import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusReading } from '@gugu/core/shared/agentStatus'
import { createAgentRuntimeStateReporter, type AgentRuntimeStateWrite } from '@gugu/core/cloud/agentRuntimeStateReporter'
import {
  createAgentRuntimeStatePublisher,
  publishAgentStatusTransitions,
  publishedStatusOf,
  samePublishedStatus,
  type PublishedAgentStatus,
} from '@gugu/core/cloud/deviceRuntimeSweep'

const idle: AgentStatusReading = { status: 'idle', detail: null, running: false, background: null }

function recordingClient() {
  const calls: Record<string, unknown>[] = []
  return {
    calls,
    client: { rpc: async (_fn: 'set_agent_runtime_state', args: Record<string, unknown>) => { calls.push(args); return { error: null } } },
  }
}

describe('#3938 the reporter carries the model name', () => {
  it('sends it as p_model_name, and null when the write says nothing about it', async () => {
    const { calls, client } = recordingClient()
    const report = createAgentRuntimeStateReporter(client)
    await report({ agentUserId: 'a', activityStatus: 'idle', modelName: 'Opus 5.5' })
    await report({ agentUserId: 'a', activityStatus: 'idle' })
    await report({ agentUserId: 'a', activityStatus: 'idle', modelName: '' })
    expect(calls.map((args) => args.p_model_name)).toEqual(['Opus 5.5', null, ''])
  })
})

describe('#3938 publishing compares the model with what the cloud holds', () => {
  it('a next value that says nothing about the model is the same publication; a different model is not', () => {
    const published = publishedStatusOf(idle, null, 'Opus 5.5')
    expect(samePublishedStatus(published, publishedStatusOf(idle, null, null))).toBe(true)
    expect(samePublishedStatus(published, publishedStatusOf(idle, null, 'Opus 5.5'))).toBe(true)
    expect(samePublishedStatus(published, publishedStatusOf(idle, null, 'Sonnet 5.5'))).toBe(false)
    expect(samePublishedStatus(published, publishedStatusOf(idle, null, ''))).toBe(false)
  })

  it('the edge publisher writes a model change alone, and remembers the cloud value across a write that says nothing', async () => {
    const published = new Map<string, PublishedAgentStatus>()
    const writes: (string | null)[] = []
    let model: string | null = 'Opus 5.5'
    let reading: AgentStatusReading = idle
    const run = () => publishAgentStatusTransitions({
      agentUserIds: ['a'],
      published,
      statusOf: () => reading,
      modelNameOf: () => model,
      report: async (_id, next) => { writes.push(next.modelName) },
      shouldBail: () => false,
    })
    await run()
    expect(writes).toEqual(['Opus 5.5'])
    // The host cannot name the model right now (the session stopped): nothing to write, the cloud keeps Opus.
    model = null
    await run()
    expect(writes).toEqual(['Opus 5.5'])
    // A reading change while it says nothing about the model: written, and the memory still holds the cloud's Opus.
    reading = { status: 'working', detail: 'running', running: true, background: null }
    await run()
    expect(writes).toEqual(['Opus 5.5', null])
    expect(published.get('a')?.modelName).toBe('Opus 5.5')
    // Only the model changes: that alone is a publication.
    model = 'Sonnet 5.5'
    await run()
    expect(writes).toEqual(['Opus 5.5', null, 'Sonnet 5.5'])
    // The host knows there is no concrete model to name: '' clears it.
    model = ''
    await run()
    expect(writes).toEqual(['Opus 5.5', null, 'Sonnet 5.5', ''])
    expect(published.get('a')?.modelName).toBe('')
  })

  it('the shared publisher keeps the published model across a write that does not carry one', async () => {
    const published = new Map()
    const publish = createAgentRuntimeStatePublisher({ published, nowMs: () => 0 })
    const writes: (string | null | undefined)[] = []
    const report = async (state: { modelName?: string | null }) => { writes.push(state.modelName) }
    await publish(() => ({ agentUserId: 'a', activityStatus: 'idle', modelName: 'Opus 5.5', runtimeKind: 'gugu', runtimeLabel: 'h' }), report)
    expect(published.get('a')?.modelName).toBe('Opus 5.5')
    // Same reading, no model: nothing changed for the cloud ⇒ no write.
    expect(await publish(() => ({ agentUserId: 'a', activityStatus: 'idle', runtimeKind: 'gugu', runtimeLabel: 'h' }), report)).toBe(false)
    expect(writes).toEqual(['Opus 5.5'])
    expect(published.get('a')?.modelName).toBe('Opus 5.5')
  })
})

describe('agent runtime publication ordering', () => {
  const initial = { agentUserId: 'a', activityStatus: 'idle', runtimeLabel: 'first' } satisfies AgentRuntimeStateWrite

  it('re-reads the latest state when a same-agent write was already in flight', async () => {
    const publish = createAgentRuntimeStatePublisher()
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let state: AgentRuntimeStateWrite = initial
    const read = vi.fn(() => state)
    const report = vi.fn(async (_state: AgentRuntimeStateWrite) => {})
      .mockImplementationOnce(async () => { started.resolve(); await gate.promise })
    const first = publish(read, report)
    await started.promise

    state = { ...initial, runtimeLabel: 'queued' }
    const second = publish(read, report)
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(report).toHaveBeenCalledOnce()
    state = { ...initial, runtimeLabel: 'latest' }
    gate.resolve()

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(report.mock.calls.map(([entry]) => entry.runtimeLabel)).toEqual(['first', 'latest'])
  })

  it('withdrawal waits for a prior write, blocks new ones and can recover after a failed removal', async () => {
    const publish = createAgentRuntimeStatePublisher()
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const report = vi.fn(async (_state: AgentRuntimeStateWrite) => {})
      .mockImplementationOnce(async () => { started.resolve(); await gate.promise })
    const first = publish(() => initial, report)
    await started.promise

    const withdrawn = vi.fn()
    const removing = publish.beginRemoval('a')
    void removing.then(withdrawn)
    expect(publish.canPublish('a')).toBe(false)
    await expect(publish(() => ({ ...initial, runtimeLabel: 'blocked' }), report)).resolves.toBe(false)
    expect(withdrawn).not.toHaveBeenCalled()
    gate.resolve()
    await first
    const release = await removing
    release(false)

    expect(publish.canPublish('a')).toBe(true)
    await expect(publish(() => initial, report)).resolves.toBe(true)
    const removed = await publish.beginRemoval('a')
    removed(true)
    expect(publish.canPublish('a')).toBe(false)
    await expect(publish(() => initial, report)).resolves.toBe(false)
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('prunes absent agents and leaves failed or declined transitions eligible for the next pass', async () => {
    const published = new Map([['gone', publishedStatusOf(idle, null, null)]])
    const report = vi.fn(async (_id: string, _next: PublishedAgentStatus): Promise<boolean> => true)
      .mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(false)
    const warn = vi.fn()
    const run = () => publishAgentStatusTransitions({
      agentUserIds: ['a', 'b'], published, statusOf: () => idle, report, warn, shouldBail: () => false,
    })

    await run()
    expect([...published.keys()]).toEqual([])
    expect(warn).toHaveBeenCalledExactlyOnceWith('[device-runtime] activity publish failed for a: write failed')
    await run()
    expect([...published.keys()]).toEqual(['a', 'b'])
    await run()
    expect(report.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a', 'b'])
  })

  it('does not let a transition overwrite a newer published reading during an awaited report', async () => {
    const published = new Map<string, PublishedAgentStatus>()
    const staged = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const pending = publishAgentStatusTransitions({
      agentUserIds: ['a'], published, statusOf: () => idle, shouldBail: () => false,
      report: async () => { started.resolve(); await staged.promise },
    })
    await started.promise
    const newer = publishedStatusOf({ ...idle, status: 'working', detail: 'running', running: true }, null, 'new model')
    published.set('a', newer)
    staged.resolve()
    await pending

    expect(published.get('a')).toBe(newer)
  })
})
