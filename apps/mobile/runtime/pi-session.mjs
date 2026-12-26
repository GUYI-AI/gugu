import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { createAgentSession, SessionManager, SettingsManager, DefaultResourceLoader, ModelRuntime } from '@earendil-works/pi-coding-agent'
import { createPhonePiObserver } from './phone-agent-live.mjs'
import { fillTablePieces } from './phone-table-pieces.mjs'
import { createRefusedCallGuard } from './phone-tool-loop.mjs'
import { modelHistory } from './phone-model-history.mjs'
import { phoneText } from './phone-text.mjs'

const turns = new Map()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function cancelTurn(sessionId) {
  const turn = turns.get(sessionId)
  if (!turn) return false
  turn.controller.abort(new Error(phoneText().taskCancelled))
  void turn.session?.abort()
  return true
}

/** Each Gugu session owns its Pi transcript and cancellation boundary. No CLI tools are loaded. */
export async function runTurn(command, { emit, extraTools: tools = [], systemPrompt = '', onRecord = async () => undefined }) {
  if (!UUID.test(command.sessionId)) throw new Error('无效的手机会话标识')
  if (!UUID.test(command.contextEpoch)) throw new Error('无效的手机上下文标识')
  if (turns.has(command.sessionId)) throw new Error('这条会话还在运行')
  const turn = { controller: new AbortController(), session: null, loop: null }
  turns.set(command.sessionId, turn)
  if (command.cancelled) turn.controller.abort()
  const context = { sessionId: command.sessionId, ...(command.agentUserId ? { agentUserId: command.agentUserId } : {}) }
  const output = (event) => emit({ ...event, ...context })
  const modelConfig = command.modelConfig ?? command
  try {
    turn.controller.signal.throwIfAborted()
    const cwd = join(process.env.GUGU_AGENT_HOME, command.sessionId, command.contextEpoch)
    await mkdir(cwd, { recursive: true })
    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) throw new Error('手机工具名称重复')
    const settingsManager = SettingsManager.inMemory({ defaultProvider: 'gugu', defaultModel: modelConfig.model, defaultThinkingLevel: 'off' })
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPromptOverride: () => `You are a Pi task agent running inside the Gugu Android App. Answer briefly, in the language of the person you are answering. Current phone time ${new Date().toISOString()}, time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}. You have only the controlled tools listed, no shell. State phone data only after actually calling a tool; if permission fails, say so plainly.\n${systemPrompt || command.systemPrompt || ''}` })
    await resourceLoader.reload()
    turn.controller.signal.throwIfAborted()
    const modelRuntime = await ModelRuntime.create({ modelsPath: null, authPath: join(cwd, 'auth.json'), refreshOnCreate: false })
    modelRuntime.registerProvider('gugu', {
      baseUrl: modelConfig.baseUrl, apiKey: modelConfig.apiKey, api: 'openai-completions',
      models: [{ id: modelConfig.model, name: modelConfig.model, reasoning: modelConfig.reasoning === true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: modelConfig.contextWindow || 128000, maxTokens: 32000 }],
    })
    turn.controller.signal.throwIfAborted()
    const sessionManager = SessionManager.continueRecent(cwd, join(cwd, 'sessions'))
    const created = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, model: modelRuntime.getModel('gugu', modelConfig.model), thinkingLevel: 'off', settingsManager, resourceLoader,
      tools: tools.map((tool) => tool.name), customTools: tools, sessionManager })
    turn.session = created.session
    // A turn the guard below ends has failed; only one a person stopped is a stopped reply.
    turn.session.agent.transformContext = (messages, signal) => modelHistory(messages, turn.loop ? undefined : signal)
    await onRecord({ path: sessionManager.getSessionFile(), providerSessionId: sessionManager.getSessionId() })
    const observe = createPhonePiObserver({ jobId: command.jobId ?? command.sessionId, sessionManager, emit: output })
    // Ends the turn as failed, not cancelled: nobody stopped it, and its chat is told why.
    const guard = createRefusedCallGuard((reason) => { turn.loop = reason; void turn.session.abort() })
    turn.session.subscribe((event) => {
      fillTablePieces(event, turn.session.agent.state.messages)
      observe(event)
      guard(event)
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') output({ type: 'text', text: event.assistantMessageEvent.delta })
      if (event.type === 'tool_execution_start') output({ type: 'tool_start', name: event.toolName, args: event.args })
      if (event.type === 'tool_execution_end') output({ type: 'tool_end', name: event.toolName, result: event.result, isError: event.isError })
    })
    output({ type: 'started', node: process.version, platform: process.platform, arch: process.arch, pid: process.pid })
    turn.controller.signal.throwIfAborted()
    await turn.session.prompt(command.prompt)
    const last = turn.session.messages.at(-1)
    if (turn.loop) return { status: 'failed', text: '', error: turn.loop }
    if (turn.controller.signal.aborted || last?.stopReason === 'aborted') return { status: 'cancelled', text: '' }
    if (last?.role === 'assistant' && last.stopReason === 'error') return { status: 'failed', text: '', error: last.errorMessage || 'Model request failed' }
    return { status: 'done', text: turn.session.getLastAssistantText() ?? '' }
  } catch (error) {
    if (turn.loop) return { status: 'failed', text: '', error: turn.loop }
    if (turn.controller.signal.aborted) return { status: 'cancelled', text: '' }
    throw error
  } finally {
    turn.session?.dispose()
    if (turns.get(command.sessionId) === turn) turns.delete(command.sessionId)
  }
}
