import { codexReasoningText, codexReplyText } from '../../../shared/reasoningText.mjs'
import {
  asRecord,
  cleanText,
  entryTimestamp,
  isReceiptTurn,
  nonEmptyString,
  type JsonlTranscriptSourceSpec,
  type TranscriptFrame
} from '../transcriptSource'
import { isDeliveryEnvelope } from '../deliveryEnvelope'
import { contextText, contextToolRefs, type ContextFrame } from './contextProjection'

function codexContext(entry: Record<string, unknown>, record: CodexRecord): ContextFrame {
  const payload = asRecord(entry.payload)
  const loaded: NonNullable<ContextFrame['loaded']> = []
  if (entry.type === 'session_meta') {
    const text = contextText(payload?.base_instructions)
    if (text !== null) loaded.push({ path: null, kind: 'base-instructions', scope: 'Global', chars: text.length, truncated: false, at: record.timestamp })
  }
  const visit = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(visit); return }
    const object = asRecord(value)
    if (!object) return
    const agents = asRecord(object.agents_md)
    if (agents && typeof agents.directory === 'string') {
      const text = contextText(agents.text)
      if (text !== null) loaded.push({ path: `${agents.directory.replace(/[\\/]$/, '')}/AGENTS.md`, kind: 'instruction-file', scope: 'Project', chars: text.length, truncated: false, at: record.timestamp })
    }
    Object.values(object).forEach(visit)
  }
  // Inspect only world_state metadata, never the tool outputs or reasoning records that share this file.
  if (entry.type === 'world_state' || payload?.type === 'world_state') visit(payload ?? entry.world_state)
  else if (payload?.world_state !== undefined) visit(payload.world_state)
  else if (entry.world_state !== undefined) visit(entry.world_state)
  return { loaded, refs: record.item?.kind === 'tool_call' ? contextToolRefs(record.item.name, record.item.input) : [] }
}

// 24 份真实 rollout 各只有一条 session_meta，不能像 Claude 那样逐行寻找通用元数据。
// 导入清单和会话时间线共用 readCodexRecord。每份 rollout 有一条 session_meta，
// 对话在 response_item 的 payload 中，以 input_text / output_text 区分收发。

export type CodexRecordItem =
  | { kind: 'text'; role: 'user' | 'assistant'; text: string; id?: string }
  | { kind: 'thinking'; text: string; id?: string }
  /** `wrapper`: code mode's `exec` call, whose code runs the tools Codex completes as items of their own (`command`, …). */
  | { kind: 'tool_call'; id: string; name: string; input: unknown; namespace?: string; wrapper?: true }
  | { kind: 'tool_result'; callId: string; output: unknown; failed: boolean }
  | { kind: 'file_change'; id: string; failed: boolean; changes: Array<{ path: string; kind: { type: 'add' | 'delete' } | { type: 'update'; move_path: string | null }; diff: string }> }
  | { kind: 'subagent'; id: string; threadId: string; name: string; activity: string }
  | { kind: 'mcp_call'; id: string; call: Record<string, unknown>; failed: boolean }
  /** A command Codex completed as an item (`item_completed` `CommandExecution`), keyed as the app-server keys it live. */
  | { kind: 'command'; id: string; command: string; input: Record<string, unknown>; output: string; failed: boolean }
  /** A picture Codex looked at (`item_completed` `ImageView`). */
  | { kind: 'image_view'; id: string; path: string }
  | { kind: 'image_generation'; id: string; status: 'in_progress' | 'completed' | 'failed'; result?: unknown; savedPath?: unknown }
  /** A context compaction Codex completed (`item_completed` `ContextCompaction`): `/compact` and automatic alike. */
  | { kind: 'compaction'; id: string }

/** 这一行把这一轮收在哪。`aborted` = 用户打断。 */
type CodexRecordEnd = 'end_turn' | 'failed' | 'aborted'

export interface CodexRecord {
  /** `session_meta` 那一行带的会话元信息。 */
  meta?: { providerSessionId?: string; cwd?: string; sidechain: boolean }
  timestamp: string | null
  /** 新的一轮从这一行开始。 */
  turnStart: boolean
  item: CodexRecordItem | null
  end: CodexRecordEnd | null
  /** What a failed turn's `task_complete` recorded as its error (`error.message`: the provider's body, word for word). */
  failure?: string
  /**
   * The id of a reply or reasoning Codex completed as an item of its turn (`item_completed` `AgentMessage` /
   * `Reasoning`). Codex's own history shows those items; a model output it records with no such item is not one of
   * them (the handoff summary a compaction writes).
   */
  completedOutput?: string
  /** The id of the person's message Codex completed as an item of its turn (`item_completed` `UserMessage`). */
  completedInput?: string
}

/**
 * Codex 的注入块不是对话内容：与 claude 同口径，非投递 envelope 的 `'<'` 开头 user 文本视为机器注入
 * （`<environment_context>` / `<permissions…>` / `<user_instructions>` / `<turn_context>` /
 * `<agent_identity>` / `<INSTRUCTIONS>` 等；实测清单里还会漂出 ACP 注入的 `<agent_identity>`），
 * 另加 AGENTS.md 正文前缀。
 */
const INJECTED_USER_PREFIXES = ['# AGENTS.md instructions']

/** 「是不是用户说的话」的唯一判据。 */
function isUserText(text: string): boolean {
  const trimmed = text.trim()
  // What the host types for the person is theirs: a delivery, or what the timeline draws as a receipt.
  if (trimmed.startsWith('<')) return isDeliveryEnvelope(trimmed) || isReceiptTurn(trimmed)
  return !INJECTED_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
}

export function isCodexSubagent(payload: Record<string, unknown>): boolean {
  const source = asRecord(payload.source)
  const subagent = asRecord(source?.subagent)
  const threadSpawn = asRecord(subagent?.thread_spawn)
  return Boolean(
    nonEmptyString(payload.parent_thread_id)
    ?? nonEmptyString(payload.parentThreadId)
    ?? nonEmptyString(threadSpawn?.parent_thread_id)
    ?? nonEmptyString(threadSpawn?.parentThreadId),
  )
}

/** 一组块里的文字（消息正文、思考摘要、思考原文都是 `[{type, text}]`）。 */
function blockTexts(blocks: unknown): string[] {
  if (typeof blocks === 'string') return [blocks]
  if (!Array.isArray(blocks)) return []
  return blocks.flatMap((block) => {
    const text = asRecord(block)?.text
    return typeof text === 'string' && text.length > 0 ? [text] : []
  })
}

/** 只有明确的失败标记或退出码才能把调用判为失败。 */
function failedFromOutput(payload: Record<string, unknown>): boolean {
  if (payload.success === false) return true
  const structured = asRecord(payload.output)
  if (structured?.success === false) return true
  const metadata = asRecord(structured?.metadata)
  if (typeof metadata?.exit_code === 'number' && metadata.exit_code !== 0) return true
  if (typeof payload.output !== 'string') return false
  const exitCode = /^Exit code:\s*(\d+)/m.exec(payload.output)?.[1]
  return exitCode !== undefined && exitCode !== '0'
}

/** A response_item message: user or assistant text (developer/system turns are injected runtime context). */
function readMessageItem(payload: Record<string, unknown>): CodexRecordItem | null {
  const role = payload.role
  if (role !== 'user' && role !== 'assistant') return null // developer/system 位是注入的运行时上下文
  const raw = blockTexts(payload.content).join('\n')
  const text = role === 'assistant' ? codexReplyText(raw) : raw
  if (text.trim().length === 0) return null
  const id = nonEmptyString(payload.id)
  return role === 'assistant' || isUserText(text) ? { kind: 'text', role, text, ...(id ? { id } : {}) } : null
}

/** A response_item function or custom tool call; an MCP tool gets its `mcp__<server>__<tool>` title. */
function readToolCallItem(payload: Record<string, unknown>): CodexRecordItem | null {
  if (payload.type === 'custom_tool_call' && payload.name === 'exec' && !payload.namespace) {
    const id = nonEmptyString(payload.call_id)
    return id ? { kind: 'tool_call', id, name: 'exec', input: payload.input, wrapper: true } : null
  }
  const id = nonEmptyString(payload.call_id)
  const bare = nonEmptyString(payload.name)
  // An MCP tool is recorded as `namespace: "mcp__<server>"` + its bare name; `mcp__<server>__<tool>` is the title shape the reducer reads as MCP.
  const namespace = nonEmptyString(payload.namespace)
  const name = bare && namespace?.startsWith('mcp__') ? `${namespace}__${bare}`
    : bare === 'imagegen' && namespace === 'image_gen' ? 'image_gen.imagegen' : bare
  return id && name ? { kind: 'tool_call', id, name, input: payload.arguments ?? payload.input, ...(namespace === 'collaboration' ? { namespace } : {}) } : null
}

function readResponseItem(payload: Record<string, unknown>): CodexRecordItem | null {
  switch (payload.type) {
    case 'message':
      return readMessageItem(payload)
    case 'reasoning': {
      // 摘要是 `summary_text` 块，原文是 `reasoning_text` 块；`encrypted_content` 不进任何一组。
      const text = codexReasoningText(blockTexts(payload.summary), blockTexts(payload.content))
      const id = nonEmptyString(payload.id)
      return text ? { kind: 'thinking', text, ...(id ? { id } : {}) } : null
    }
    case 'function_call':
    case 'custom_tool_call':
      return readToolCallItem(payload)
    case 'function_call_output':
    case 'custom_tool_call_output': {
      const callId = nonEmptyString(payload.call_id)
      return callId ? { kind: 'tool_result', callId, output: payload.output, failed: failedFromOutput(payload) } : null
    }
    default:
      return null
  }
}

/** Completed native file operations carry structured changes independently of model tool-call strings. */
function readFileChange(item: Record<string, unknown>): Extract<CodexRecordItem, { kind: 'file_change' }> | null {
  const id = nonEmptyString(item.id)
  const nativeChanges = asRecord(item.changes)
  if (!id || !nativeChanges) return null
  const changes: Extract<CodexRecordItem, { kind: 'file_change' }>['changes'] = []
  for (const [path, value] of Object.entries(nativeChanges)) {
    const change = asRecord(value)
    if ((change?.type === 'add' || change?.type === 'delete') && typeof change.content === 'string') {
      changes.push({ path, kind: { type: change.type }, diff: change.content })
    } else if (change?.type === 'update' && typeof change.unified_diff === 'string'
      && (change.move_path === null || typeof change.move_path === 'string')) {
      changes.push({ path, kind: { type: 'update', move_path: change.move_path }, diff: change.unified_diff })
    } else throw new Error('Unsupported recorded Codex file change')
  }
  if (!['completed', 'failed', 'declined'].includes(String(item.status))) throw new Error('Unsupported recorded Codex file status')
  return { kind: 'file_change', id, changes, failed: item.status !== 'completed' }
}

/** An MCP call as the live app-server item has it (`mcpToolCall`), read as that item is read (`codexMcpCall`). */
function readMcpCall(item: Record<string, unknown>): Extract<CodexRecordItem, { kind: 'mcp_call' }> | null {
  const id = nonEmptyString(item.id)
  return id ? { kind: 'mcp_call', id, call: item, failed: item.status !== 'completed' } : null
}

/**
 * A completed command as the app-server's `commandExecution` item has it live: the command line joined as one string
 * (53 of 53 runtime titles in two measured sessions read so; none of those words held a quote), its working directory,
 * and the output the terminal showed.
 */
function readCommand(item: Record<string, unknown>): Extract<CodexRecordItem, { kind: 'command' }> | null {
  const id = nonEmptyString(item.id)
  if (!id) return null
  const command = typeof item.command === 'string' ? item.command
    : Array.isArray(item.command) ? item.command.map((part) => shellQuote(String(part))).join(' ') : ''
  const output = item.aggregated_output
  return {
    kind: 'command', id, command, input: { command, ...(typeof item.cwd === 'string' ? { cwd: item.cwd } : {}) },
    output: typeof output === 'string' ? output : '',
    failed: item.status !== 'completed' || (typeof item.exit_code === 'number' && item.exit_code !== 0),
  }
}

/** One word of a command line, quoted as a POSIX shell reads it back (Python's `shlex.quote`). */
function shellQuote(word: string): string {
  if (word === '') return "''"
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'"'"'`)}'`
}

// response_item 和 event_msg 都记录了对话正文。取前者避免重复，将后者用于回合边界、
// 原生文件操作、子代理活动和 code mode 中只由 McpToolCall 记录的真实 MCP 调用。
// In 40 local rollouts, response_item/message and event_msg/agent_message each recorded 242 assistant messages. Reading both makes duplicate bubbles.
export function readCodexRecord(entry: Record<string, unknown>): CodexRecord {
  const payload = asRecord(entry.payload)
  const event = entry.type === 'event_msg' ? payload?.type : undefined
  const record: CodexRecord = {
    timestamp: entryTimestamp(entry),
    turnStart: event === 'task_started',
    item: entry.type === 'response_item' && payload ? readResponseItem(payload) : null,
    // 失败的一轮也记成 `task_complete`,区别是带着 `error`:codex 自己就按这一格判 Failed
    // (app-server-protocol `thread_history_projection.rs` 对 TurnComplete 的投影)。
    end:
      event === 'task_complete'
        ? payload?.error == null ? 'end_turn' : 'failed'
        : event === 'turn_aborted' ? 'aborted' : null
  }
  const failure = record.end === 'failed' ? asRecord(payload?.error)?.message : undefined
  if (typeof failure === 'string' && failure.trim()) record.failure = failure
  if (event === 'item_completed') readCompletedItem(record, payload)
  if (event === 'image_generation_begin' || event === 'image_generation_end') {
    record.item = readImageGeneration(payload, event === 'image_generation_begin')
  }
  if (entry.type === 'session_meta' && payload) {
    record.meta = { providerSessionId: nonEmptyString(payload.id), cwd: nonEmptyString(payload.cwd), sidechain: isCodexSubagent(payload) }
  }
  return record
}

function readImageGeneration(payload: Record<string, unknown> | null, starting: boolean): CodexRecordItem | null {
  const id = nonEmptyString(payload?.call_id)
  const status = starting ? 'in_progress' : payload?.status
  if (!id || (status !== 'in_progress' && status !== 'completed' && status !== 'failed')) return null
  return { kind: 'image_generation', id, status, result: payload?.result, savedPath: payload?.saved_path }
}

/**
 * Codex 0.174 records a picture its `exec` code made (`tools.image_gen__imagegen`) as one completed `Extension` item,
 * not as image_generation_begin/_end: the same result and saved file, keyed by the generation's own id
 * (`generated_images/<thread>/<id>.png`), with no image tool call of its own before it.
 */
function readExtensionImage(item: Record<string, unknown>): CodexRecordItem | null {
  const id = nonEmptyString(item.id)
  const status = item.status
  if (!id || (status !== 'in_progress' && status !== 'completed' && status !== 'failed')) return null
  return { kind: 'image_generation', id, status, result: item.result, savedPath: item.savedPath }
}

/** event_msg/item_completed: the native items, and the completed input/output ids, the model history cannot express. */
function readCompletedItem(record: CodexRecord, payload: Record<string, unknown> | null): void {
  const item = asRecord(payload?.item)
  if (!item || typeof item.id !== 'string') return
  const { id, type } = item
  if (type === 'FileChange') record.item = readFileChange(item)
  else if (type === 'McpToolCall') record.item = readMcpCall(item)
  else if (type === 'CommandExecution') record.item = readCommand(item)
  else if (type === 'ImageView' && typeof item.path === 'string' && item.id) record.item = { kind: 'image_view', id: item.id, path: item.path }
  else if (type === 'Extension' && item.kind === 'image_gen.generation') record.item = readExtensionImage(item)
  else if (type === 'SubAgentActivity' && typeof item.agent_thread_id === 'string' && typeof item.agent_path === 'string') {
    record.item = { kind: 'subagent', id, threadId: item.agent_thread_id, name: item.agent_path, activity: String(item.kind) }
  } else if (!id) return
  else if (type === 'ContextCompaction') record.item = { kind: 'compaction', id }
  else if (type === 'AgentMessage' || type === 'Reasoning') record.completedOutput = id
  else if (type === 'UserMessage') record.completedInput = id
}

export const codexTranscriptSource: JsonlTranscriptSourceSpec = {
  channel: 'jsonl',
  id: 'codex',
  fileExtension: '.jsonl',

  recordsDir: 'sessions',

  readFrame(entry, view): TranscriptFrame | null {
    const record = readCodexRecord(entry)
    const context = view === 'context' ? { context: codexContext(entry, record) } : {}
    if (record.meta) {
      const { providerSessionId, cwd, sidechain } = record.meta
      const meta = asRecord(entry.payload)
      // Gugu can launch Codex with a personal subscription or a custom provider too.
      const guguOrigin = meta?.originator === 'gugu' || meta?.model_provider === 'gugu_platform'
      return { providerSessionId, cwd, ...context, ...(guguOrigin ? { guguOrigin: true } : {}), ...(sidechain ? { sidechain: true } : {}) }
    }
    // 摘录只要对话正文：工具调用/结果/思考一律不算。
    if (record.item?.kind !== 'text') return view === 'context' ? context : null
    const content = cleanText(record.item.text)
    if (record.item.role === 'user' && content?.startsWith('Side conversation boundary. Everything before this boundary is inherited')) return view === 'context' ? context : null
    return content ? { ...context, turn: { role: record.item.role, content, createdAt: record.timestamp } } : view === 'context' ? context : null
  }
}
