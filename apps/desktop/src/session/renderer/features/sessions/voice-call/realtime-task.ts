import type { TranscriptTurn } from '@gugu/session-core/acp/client'

type Task = { id: string; callId: string; text: string; submittedAt: number; previousTurns: ReadonlySet<string>; turnId?: string }

export class RealtimeTask {
  private pending?: Task
  private readonly handled = new Set<string>()
  private readonly observedTurns = new Set<string>()

  constructor(private readonly options: {
    onDelegated: (task: string) => void
    submit: (text: string, id: string) => Promise<unknown>
    cancel: (id: string, turnId?: string) => Promise<{ message: string; removed?: boolean }>
    needsPermission: (turnId: string) => boolean
    result: (callId: string, output: string, completion?: { id: string; task: string }) => void
  }) {}

  async call(callId: string, name: string, args: unknown): Promise<void> {
    if (this.handled.has(callId)) return
    this.handled.add(callId)
    const task = this.pending
    if (name === 'task_status') {
      this.options.result(callId, !task ? '当前通话没有在途任务。' : task.turnId && this.options.needsPermission(task.turnId)
        ? '正在等待用户在咕咕会话中审批或回答。' : task.turnId ? 'Agent 正在执行任务。' : '任务已提交，等待 Agent 接收。')
      return
    }
    if (name === 'cancel_task') {
      if (!task) { this.options.result(callId, '没有待停止的任务。'); return }
      const result = await this.options.cancel(task.id, task.turnId).catch(() => ({ message: '停止请求失败。', removed: false }))
      if (result.removed && this.pending === task) {
        this.pending = undefined
        this.options.result(task.callId, '已取消排队任务。', { id: task.id, task: task.text })
      }
      this.options.result(callId, result.message)
      return
    }
    if (name !== 'delegate_task') { this.options.result(callId, '不支持该操作。'); return }
    if (task) { this.options.result(callId, '已有一个任务在途。请在当前任务结束后重试。'); return }
    let value: unknown = args
    if (typeof args === 'string') {
      try { value = JSON.parse(args) } catch { value = undefined }
    }
    const text = value && typeof value === 'object' && 'task' in value && typeof value.task === 'string' ? value.task.trim() : ''
    if (!text || text.length > 4_000) { this.options.result(callId, '没有收到有效的任务内容。'); return }
    const next = { id: crypto.randomUUID(), callId, text, submittedAt: Date.now(), previousTurns: new Set(this.observedTurns) }
    this.pending = next
    try {
      const submission = this.options.submit(text, next.id)
      this.options.onDelegated(text)
      await submission
    }
    catch {
      if (this.pending !== next) return
      this.pending = undefined
      this.options.result(callId, '任务提交失败。', { id: next.id, task: next.text })
    }
  }

  observeTranscript(committed: readonly TranscriptTurn[], active?: TranscriptTurn): void {
    const task = this.pending
    if (task) {
      // The timeline may commit multiple turns in one refresh. Find this request, even when it isn't the last turn.
      const settled = committed.findLast(turn => turn.outcome && this.matches(turn, task))
        ?? committed.findLast(turn => this.isCandidate(turn, task, true))
      if (settled) this.observe(settled, true)
      else if (active) this.observe(active, false)
    }
    for (const turn of committed) this.observedTurns.add(this.identity(turn))
    if (active) this.observedTurns.add(this.identity(active))
  }

  private identity(turn: TranscriptTurn): string { return turn.referenceId ?? turn.id }

  private matches(turn: TranscriptTurn, task: Task): boolean {
    const user = turn.items.find(item => item.kind === 'message' && item.role === 'user')
    if (user?.kind !== 'message') return false
    if (user._meta?.guguClientMessageId === task.id || user.id === task.id) return true
    const identity = this.identity(turn)
    if (task.previousTurns.has(identity)) return false
    return user.text.trim().replace(/\s+/gu, ' ') === task.text.trim().replace(/\s+/gu, ' ')
  }

  private isCandidate(turn: TranscriptTurn, task: Task, ended: boolean): boolean {
    if (this.matches(turn, task)) return true
    if (task.previousTurns.has(this.identity(turn)) || !turn.startedAt || turn.startedAt < task.submittedAt || !ended || !turn.outcome) return false
    return turn.initiator === 'user'
  }

  observe(turn: TranscriptTurn, ended: boolean): void {
    const task = this.pending
    if (!task || (!this.matches(turn, task) && !this.isCandidate(turn, task, ended))) return
    task.turnId = turn.referenceId ?? turn.id
    // The committed timeline can contain the optimistic user message before the Agent finishes.
    if (!ended || !turn.outcome) return
    this.pending = undefined
    const text = turn.items.flatMap(item => item.kind === 'message' && item.role === 'assistant' && !item.ownerNotification ? [item.text] : []).join('\n')
    const status = turn.outcome.kind
    const output = status === 'error' ? 'Agent 执行失败，详见咕咕会话。' : status === 'cancelled' ? 'Agent 任务已停止。' :
      status === 'done' ? (text.length > 20_000 ? `${text.slice(0, 20_000)}\n其余结果见咕咕会话。` : text || 'Agent 已结束任务，未提供文字结果。') :
        'Agent 回合已经结束，咕咕未确认任务结果。'
    this.options.result(task.callId, output, { id: task.id, task: task.text })
  }
}
