import type { TranscriptTurn } from '@gugu/session-core/acp/client'

type Task = { id: string; callId: string; text: string; submittedAt: number; previousTurns: ReadonlySet<string>; turnId?: string }

export class RealtimeTask {
  private pending?: Task
  private readonly handled = new Set<string>()
  private readonly observedTurns = new Set<string>()

  constructor(private readonly options: {
    translate: import('@renderer/localization/use-session-messages').SessionTranslate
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
      this.options.result(callId, !task ? this.options.translate('voice.call.task.idle') : task.turnId && this.options.needsPermission(task.turnId)
        ? this.options.translate('voice.call.task.approval') : task.turnId ? this.options.translate('voice.call.task.working') : this.options.translate('voice.call.task.queued'))
      return
    }
    if (name === 'cancel_task') {
      if (!task) { this.options.result(callId, this.options.translate('voice.call.task.nothingToCancel')); return }
      const result = await this.options.cancel(task.id, task.turnId).catch(() => ({ message: this.options.translate('voice.call.task.cancelFailed'), removed: false }))
      if (result.removed && this.pending === task) {
        this.pending = undefined
        this.options.result(task.callId, this.options.translate('voice.call.task.queueCancelled'), { id: task.id, task: task.text })
      }
      this.options.result(callId, result.message)
      return
    }
    if (name !== 'delegate_task') { this.options.result(callId, this.options.translate('voice.call.task.unsupported')); return }
    if (task) { this.options.result(callId, this.options.translate('voice.call.task.busy')); return }
    await this.delegate(callId, args)
  }

  private async delegate(callId: string, args: unknown): Promise<void> {
    let value: unknown = args
    if (typeof args === 'string') {
      try { value = JSON.parse(args) } catch { value = undefined }
    }
    const text = value && typeof value === 'object' && 'task' in value && typeof value.task === 'string' ? value.task.trim() : ''
    if (!text || text.length > 4_000) { this.options.result(callId, this.options.translate('voice.call.task.invalid')); return }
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
      this.options.result(callId, this.options.translate('voice.call.task.submitFailed'), { id: next.id, task: next.text })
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
    const output = status === 'error' ? this.options.translate('voice.call.task.failed') : status === 'cancelled' ? this.options.translate('voice.call.task.cancelled') :
      status === 'done' ? (text.length > 20_000 ? `${text.slice(0, 20_000)}\n${this.options.translate('voice.call.task.remaining')}` : text || this.options.translate('voice.call.task.empty')) :
        this.options.translate('voice.call.task.unknown')
    this.options.result(task.callId, output, { id: task.id, task: task.text })
  }
}
