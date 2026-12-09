import { CodexReplyUpdates, codexReplyDisplay } from '../../../../packages/core/src/local/codex-memory-display.ts'
import { codexTerminalUpdate } from './codex-terminals.mjs'
const terminalState = (status) => ({ completed: 'completed', failed: 'failed', errored: 'failed', interrupted: 'cancelled', shutdown: 'cancelled', notFound: 'disconnected' })[status]

// A child's prompt is its task, not its name: keep the list label short (a real nickname from thread/started overrides it).
const shortName = (prompt) => { const line = (prompt ?? '').trim().split('\n')[0]; return line.length > 30 ? `${line.slice(0, 30)}…` : line || undefined }

/** Consumes the official app-server's child-thread events. No provider fork or additional agent process. */
export function createCodexSubagents({ rootId, emit, request, itemTool, reasoningText }) {
  const children = new Map()
  const pendingThreads = new Map()
  const streamed = new Map()
  const finished = new Set()
  const replies = new Map()
  const repliesOf = id => {
    if (!replies.has(id)) replies.set(id, new CodexReplyUpdates())
    return replies.get(id)
  }

  const stream = (id, update) => emit(update, id)
  const state = (id, value, extra = {}) => {
    if (value !== 'running' && replies.has(id)) {
      for (const update of replies.get(id).flush()) stream(id, update)
      replies.delete(id)
    }
    const child = children.get(id)
    emit({ sessionUpdate: 'subagent_update', sessionId: id,
      capabilities: { cancel: child?.turnId ? {} : null } }, child.parent)
    stream(id, { sessionUpdate: 'state_update',
      state: value === 'running' ? 'running' : value === 'disconnected' ? 'unknown' : 'idle',
      ...(value === 'running' || value === 'disconnected' ? {} : {
        stopReason: value === 'cancelled' ? 'cancelled' : value === 'failed' ? 'error' : 'end_turn',
        ...(extra.summary ? { _meta: { summary: extra.summary } } : {}),
      }),
    })
  }

  function register(id, parent, info = {}) {
    if (!id || id === rootId() || (parent !== rootId() && !children.has(parent))) return
    const previous = children.get(id)
    const child = { ...previous, id, parent, ...Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined)) }
    children.set(id, child)
    emit({ sessionUpdate: 'subagent_update', sessionId: id,
      ...(child.name ? { title: child.name } : {}),
      ...(child.task ? { description: child.task } : {}),
      capabilities: { cancel: child.turnId ? {} : null },
    }, parent)
    if (info.request !== undefined && info.request !== previous?.request) stream(id, {
      sessionUpdate: 'user_message', messageId: info.launchToolCallId,
      content: [{ type: 'text', text: info.request }],
    })
    if (info.model && info.model !== previous?.model) stream(id, {
      sessionUpdate: 'config_option_update', configOptions: [{ configId: 'model', name: 'Model',
        category: 'model', type: 'select', currentValue: info.model,
        options: [{ value: info.model, name: info.model }] }],
    })
    for (const [pendingId, thread] of pendingThreads) {
      if (thread.parent === id) { pendingThreads.delete(pendingId); register(pendingId, id, thread.info) }
    }
    return child
  }

  function activity(parent, item, reportState = true) {
    if (item.type === 'subAgentActivity') {
      const id = item.agentThreadId
      const child = children.get(id) ?? register(id, parent, { name: item.agentPath, launchToolCallId: item.id })
      if (!child) return false
      if (reportState && ['completed', 'interrupted'].includes(item.kind)) state(id, item.kind === 'completed' ? 'completed' : 'cancelled')
      // Handing more work to a child the parent already has is one of the parent's own steps, not a lifecycle report.
      // A child first seen through this very item (its launch predates this process) gets its card instead, as before;
      // the item arrives twice (started, completed), so it is matched by id, not by whether the child is known yet.
      return item.kind !== 'interacted' || child.launchToolCallId === item.id
    }
    if (item.type !== 'collabAgentToolCall') return false
    // Only a launch becomes a child's card (its item/started has no receivers yet). Waiting on or messaging children it
    // already has stays a step of the parent's turn; swallowed, a turn spent waiting on its children showed no steps at all.
    let launched = item.tool === 'spawnAgent'
    for (const id of item.receiverThreadIds ?? []) {
      const child = children.get(id) ?? register(id, parent, {
        name: shortName(item.prompt), task: item.prompt, model: item.model,
        request: item.prompt, launchToolCallId: item.id,
      })
      if (!child) continue
      launched ||= child.launchToolCallId === item.id
      const reported = item.agentsStates?.[id]
      const outcome = terminalState(reported?.status)
      if (reportState && outcome) state(id, outcome, { summary: typeof reported.message === 'string' ? codexReplyDisplay(reported.message).text : undefined })
    }
    return launched
  }

  function wholeItem(id, item, completed, replaying = false) {
    if (activity(id, item, !replaying)) return
    const key = `${id}:${item.id}`
    if (completed && finished.has(key)) return
    if (completed) finished.add(key)
    if (completed && item.type === 'userMessage') stream(id, { sessionUpdate: 'user_message', messageId: item.id, content: item.content })
    if (completed && item.type === 'agentMessage') {
      const update = repliesOf(id).complete(String(item.id), streamed.has(key) ? '' : String(item.text ?? ''), item.memoryCitation)
      if (update) stream(id, update)
    }
    if (completed && !streamed.has(key)) {
      if (item.type === 'reasoning') {
        const text = reasoningText(item.summary ?? [], item.content ?? [])
        if (text) stream(id, { sessionUpdate: 'agent_thought_chunk', messageId: item.id, content: { type: 'text', text } })
      }
    }
    const terminal = codexTerminalUpdate(item, item.id, completed)
    if (terminal) stream(id, terminal)
    const tool = itemTool(item)
    if (tool) stream(id, {
      sessionUpdate: completed ? 'tool_call_update' : 'tool_call', toolCallId: item.id,
      status: completed ? item.status === 'failed' ? 'failed' : 'completed' : 'in_progress', ...tool,
    })
  }

  function onNotification(message) {
    const { method, params = {} } = message
    if (method === 'thread/started') {
      const thread = params.thread ?? {}
      const source = thread.source?.subAgent?.thread_spawn
      if (!source?.parent_thread_id) return false
      const info = { name: thread.agentNickname ?? source.agent_nickname ?? thread.agentRole ?? source.agent_role ?? source.agent_path }
      if (!register(thread.id, source.parent_thread_id, info)) pendingThreads.set(thread.id, { parent: source.parent_thread_id, info })
      return true
    }
    const id = params.threadId
    if (id !== rootId() && !children.has(id)) return false
    // A child's items reach `activity` through `wholeItem`; the root's go through it here and render on the parent otherwise.
    if (id === rootId()) return (method === 'item/started' || method === 'item/completed') && activity(id, params.item ?? {})
    const child = children.get(id)
    if (method === 'turn/started') {
      child.turnId = params.turn?.id
      state(id, 'running', { canCancel: Boolean(child.turnId) })
    } else if (method === 'turn/completed') {
      child.turnId = undefined
      const outcome = terminalState(params.turn?.status)
      if (outcome) state(id, outcome, { summary: params.turn?.error?.message })
    } else if (method === 'thread/status/changed' && params.status?.type === 'systemError') {
      child.turnId = undefined
      state(id, 'failed')
    } else if (method === 'item/agentMessage/delta' || method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') {
      const key = `${id}:${params.itemId}`
      const part = params.summaryIndex ?? params.contentIndex ?? 0
      const previous = streamed.get(key)
      streamed.set(key, part)
      if (method === 'item/agentMessage/delta') {
        const update = repliesOf(id).delta(String(params.itemId), String(params.delta ?? ''))
        if (update) stream(id, update)
        return true
      }
      stream(id, {
        sessionUpdate: 'agent_thought_chunk',
        messageId: params.itemId,
        content: { type: 'text', text: `${previous !== undefined && previous !== part ? '\n\n' : ''}${params.delta ?? ''}` },
      })
    } else if (method === 'item/commandExecution/outputDelta') {
      stream(id, { sessionUpdate: 'terminal_output_chunk', terminalId: String(params.itemId), data: Buffer.from(String(params.delta ?? ''), 'utf8').toString('base64') })
    } else if (method === 'item/started' || method === 'item/completed') {
      wholeItem(id, params.item ?? {}, method === 'item/completed')
    }
    // Child configuration, usage, compaction and other lifecycle events never mutate the parent's state.
    return true
  }

  return {
    onNotification,
    // Relationships come from the parent; each child's own turns supply its history and lifecycle.
    replayItem: (item) => activity(rootId(), item, false),
    async replayChildren(deadline = Date.now() + 15_000) {
      for (const child of children.values()) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error('Codex child history read exceeded the session load deadline')
        const result = await request('thread/read', { threadId: child.id, includeTurns: true }, remaining)
        if (!result.thread) throw new Error(`Codex child history ${child.id} returned no thread`)
        for (const turn of result.thread?.turns ?? []) {
          state(child.id, 'running', { canCancel: false })
          for (const item of turn.items ?? []) wholeItem(child.id, item, true, true)
          const outcome = terminalState(turn.status)
          if (outcome) state(child.id, outcome)
          else if (turn.status === 'inProgress') { child.turnId = turn.id; state(child.id, 'running', { canCancel: true }) }
        }
      }
    },
    async stop(id) {
      const child = children.get(id)
      if (!child?.turnId) throw new Error(`Codex child ${id} has no running turn to interrupt`)
      await request('turn/interrupt', { threadId: id, turnId: child.turnId })
    },
  }
}
