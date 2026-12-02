import { codexTerminalUpdate } from './codex-terminals.mjs'
const terminalState = (status) => ({ completed: 'completed', failed: 'failed', errored: 'failed', interrupted: 'cancelled', shutdown: 'cancelled', notFound: 'disconnected' })[status]

// A child's prompt is its task, not its name: keep the list label short (a real nickname from thread/started overrides it).
const shortName = (prompt) => { const line = (prompt ?? '').trim().split('\n')[0]; return line.length > 30 ? `${line.slice(0, 30)}…` : line || undefined }

function stream({ emit }, id, update) {
  emit(update, id)
}

function state(context, id, value, extra = {}) {
  const { children, emit } = context
  const child = children.get(id)
  emit({ sessionUpdate: 'subagent_update', sessionId: id,
    capabilities: { cancel: child?.turnId ? {} : null } }, child.parent)
  stream(context, id, { sessionUpdate: 'state_update',
    state: value === 'running' ? 'running' : value === 'disconnected' ? 'unknown' : 'idle',
    ...(value === 'running' || value === 'disconnected' ? {} : {
      stopReason: value === 'cancelled' ? 'cancelled' : value === 'failed' ? 'error' : 'end_turn',
      ...(extra.summary ? { _meta: { summary: extra.summary } } : {}),
    }),
  })
}

function register(context, id, parent, info = {}) {
  const { rootId, children, pendingThreads, emit } = context
  if (!id || id === rootId() || (parent !== rootId() && !children.has(parent))) return
  const previous = children.get(id)
  const child = { ...previous, id, parent, ...Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined)) }
  children.set(id, child)
  emit({ sessionUpdate: 'subagent_update', sessionId: id,
    ...(child.name ? { title: child.name } : {}),
    ...(child.task ? { description: child.task } : {}),
    capabilities: { cancel: child.turnId ? {} : null },
  }, parent)
  if (info.request !== undefined && info.request !== previous?.request) stream(context, id, {
    sessionUpdate: 'user_message', messageId: info.launchToolCallId,
    content: [{ type: 'text', text: info.request }],
  })
  if (info.model && info.model !== previous?.model) stream(context, id, {
    sessionUpdate: 'config_option_update', configOptions: [{ configId: 'model', name: 'Model',
      category: 'model', type: 'select', currentValue: info.model,
      options: [{ value: info.model, name: info.model }] }],
  })
  for (const [pendingId, thread] of pendingThreads) {
    if (thread.parent === id) { pendingThreads.delete(pendingId); register(context, pendingId, id, thread.info) }
  }
  return child
}

function childActivity(context, parent, item, reportState) {
  const { children } = context
  const id = item.agentThreadId
  const child = children.get(id) ?? register(context, id, parent, { name: item.agentPath, launchToolCallId: item.id })
  if (!child) return false
  if (reportState && item.kind === 'completed') state(context, id, 'completed')
  if (reportState && item.kind === 'interrupted') state(context, id, 'cancelled')
  // Handing more work to a child the parent already has is one of the parent's own steps, not a lifecycle report.
  // A child first seen through this very item (its launch predates this process) gets its card instead, as before;
  // the item arrives twice (started, completed), so it is matched by id, not by whether the child is known yet.
  return item.kind !== 'interacted' || child.launchToolCallId === item.id
}

function activity(context, parent, item, reportState = true) {
  if (item.type === 'subAgentActivity') return childActivity(context, parent, item, reportState)
  if (item.type !== 'collabAgentToolCall') return false
  const { children } = context
  // Only a launch becomes a child's card (its item/started has no receivers yet). Waiting on or messaging children it
  // already has stays a step of the parent's turn; swallowed, a turn spent waiting on its children showed no steps at all.
  let launched = item.tool === 'spawnAgent'
  for (const id of item.receiverThreadIds ?? []) {
    const child = children.get(id) ?? register(context, id, parent, {
      name: shortName(item.prompt), task: item.prompt, model: item.model,
      request: item.prompt, launchToolCallId: item.id,
    })
    if (!child) continue
    launched ||= child.launchToolCallId === item.id
    const reported = item.agentsStates?.[id]
    const outcome = terminalState(reported?.status)
    if (reportState && outcome) state(context, id, outcome, { summary: reported.message })
  }
  return launched
}

function wholeItem(context, id, item, completed, replaying = false) {
  const { finished, streamed, itemTool } = context
  if (activity(context, id, item, !replaying)) return
  const key = `${id}:${item.id}`
  if (completed && finished.has(key)) return
  if (completed) finished.add(key)
  if (completed && item.type === 'userMessage') stream(context, id, { sessionUpdate: 'user_message', messageId: item.id, content: item.content })
  if (completed && !streamed.has(key)) streamWholeItemText(context, id, item)
  const terminal = codexTerminalUpdate(item, item.id, completed)
  if (terminal) stream(context, id, terminal)
  const tool = itemTool(item)
  if (tool) stream(context, id, {
    sessionUpdate: completed ? 'tool_call_update' : 'tool_call', toolCallId: item.id,
    status: completed ? item.status === 'failed' ? 'failed' : 'completed' : 'in_progress', ...tool,
  })
}

function streamWholeItemText(context, id, item) {
  const { reasoningText } = context
  if (item.type === 'agentMessage' && item.text) stream(context, id, { sessionUpdate: 'agent_message_chunk', messageId: item.id, content: { type: 'text', text: item.text } })
  if (item.type === 'reasoning') {
    const text = reasoningText(item.summary ?? [], item.content ?? [])
    if (text) stream(context, id, { sessionUpdate: 'agent_thought_chunk', messageId: item.id, content: { type: 'text', text } })
  }
}

function registerStartedThread(context, params) {
  const { pendingThreads } = context
  const thread = params.thread ?? {}
  const source = thread.source?.subAgent?.thread_spawn
  if (!source?.parent_thread_id) return false
  const info = { name: thread.agentNickname ?? source.agent_nickname ?? thread.agentRole ?? source.agent_role ?? source.agent_path }
  if (!register(context, thread.id, source.parent_thread_id, info)) pendingThreads.set(thread.id, { parent: source.parent_thread_id, info })
  return true
}

function onNotification(context, message) {
  const { rootId, children } = context
  const { method, params = {} } = message
  if (method === 'thread/started') return registerStartedThread(context, params)
  const id = params.threadId
  if (id !== rootId() && !children.has(id)) return false
  // A child's items reach `activity` through `wholeItem`; the root's go through it here and render on the parent otherwise.
  if (id === rootId()) return (method === 'item/started' || method === 'item/completed') && activity(context, id, params.item ?? {})
  routeChildNotification(context, id, method, params)
  // Child configuration, usage, compaction and other lifecycle events never mutate the parent's state.
  return true
}

function routeChildNotification(context, id, method, params) {
  const child = context.children.get(id)
  if (method === 'turn/started') {
    child.turnId = params.turn?.id
    state(context, id, 'running', { canCancel: Boolean(child.turnId) })
  } else if (method === 'turn/completed') {
    child.turnId = undefined
    const outcome = terminalState(params.turn?.status)
    if (outcome) state(context, id, outcome, { summary: params.turn?.error?.message })
  } else if (method === 'thread/status/changed' && params.status?.type === 'systemError') {
    child.turnId = undefined
    state(context, id, 'failed')
  } else if (method === 'item/agentMessage/delta' || method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') {
    streamChildDelta(context, id, method, params)
  } else if (method === 'item/commandExecution/outputDelta') {
    stream(context, id, { sessionUpdate: 'terminal_output_chunk', terminalId: String(params.itemId), data: Buffer.from(String(params.delta ?? ''), 'utf8').toString('base64') })
  } else if (method === 'item/started' || method === 'item/completed') {
    wholeItem(context, id, params.item ?? {}, method === 'item/completed')
  }
}

function streamChildDelta(context, id, method, params) {
  const { streamed } = context
  const key = `${id}:${params.itemId}`
  const part = params.summaryIndex ?? params.contentIndex ?? 0
  const previous = streamed.get(key)
  streamed.set(key, part)
  stream(context, id, {
    sessionUpdate: method === 'item/agentMessage/delta' ? 'agent_message_chunk' : 'agent_thought_chunk',
    messageId: params.itemId,
    content: { type: 'text', text: `${previous !== undefined && previous !== part ? '\n\n' : ''}${params.delta ?? ''}` },
  })
}

async function replayChildren(context, deadline = Date.now() + 15_000) {
  const { children, request } = context
  for (const child of children.values()) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Codex child history read exceeded the session load deadline')
    const result = await request('thread/read', { threadId: child.id, includeTurns: true }, remaining)
    if (!result.thread) throw new Error(`Codex child history ${child.id} returned no thread`)
    for (const turn of result.thread?.turns ?? []) {
      state(context, child.id, 'running', { canCancel: false })
      for (const item of turn.items ?? []) wholeItem(context, child.id, item, true, true)
      const outcome = terminalState(turn.status)
      if (outcome) state(context, child.id, outcome)
      else if (turn.status === 'inProgress') { child.turnId = turn.id; state(context, child.id, 'running', { canCancel: true }) }
    }
  }
}

/** Consumes the official app-server's child-thread events. No provider fork or additional agent process. */
export function createCodexSubagents({ rootId, emit, request, itemTool, reasoningText }) {
  const children = new Map()
  const context = {
    rootId, emit, request, itemTool, reasoningText, children,
    pendingThreads: new Map(),
    streamed: new Map(),
    finished: new Set(),
  }

  return {
    onNotification: (message) => onNotification(context, message),
    // Relationships come from the parent; each child's own turns supply its history and lifecycle.
    replayItem: (item) => activity(context, rootId(), item, false),
    replayChildren: (deadline = undefined) => replayChildren(context, deadline),
    async stop(id) {
      const child = children.get(id)
      if (!child?.turnId) throw new Error(`Codex child ${id} has no running turn to interrupt`)
      await request('turn/interrupt', { threadId: id, turnId: child.turnId })
    },
  }
}
