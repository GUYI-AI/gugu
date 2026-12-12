const maxAutomaticAttempts = 3
const speechPacketsToInterrupt = 5 // 100 ms of consecutive microphone activity.
const quietPacketsToEndSpeech = 100 // Two seconds of 20 ms microphone packets.

export interface TaskReport {
  id: string
  task: string
  output: string
  callId?: string
  userTurn?: number
}

/** Keep delivery separate from the conversational turn and retain results for follow-ups. */
export class RealtimeReports {
  private readonly pending: { report: TaskReport; attempts: number }[] = []
  private latest?: TaskReport
  private readonly sentCalls = new Set<string>()
  private attempt?: { report: TaskReport; stage: 'result' | 'audio' | 'draining' }

  private quietPackets?: number
  private speechPackets = 0

  get waitingForSpeechEnd(): boolean { return this.quietPackets !== undefined }

  speechStarted(): void { this.quietPackets = 0 }
  speechEnded(): void { this.quietPackets = undefined }

  // A canceled transcription may leave the provider speech gate open.
  observeMicSpeech(speaking: boolean): boolean {
    if (this.quietPackets === undefined) return false
    this.quietPackets = speaking ? 0 : this.quietPackets + 1
    if (this.quietPackets < quietPacketsToEndSpeech) return false
    this.speechEnded()
    return true
  }

  confirmMicInterruption(speaking: boolean): boolean {
    this.speechPackets = speaking && this.active ? this.speechPackets + 1 : 0
    return this.speechPackets === speechPacketsToInterrupt
  }

  enqueue(report: TaskReport): void {
    this.latest = report
    this.pending.push({ report, attempts: 0 })
  }

  get needsReport(): boolean { return !this.attempt && this.pending.some(item => item.attempts < maxAutomaticAttempts) }
  get active(): boolean { return this.attempt !== undefined }
  get hasReportAudio(): boolean { return this.attempt?.stage === 'audio' || this.attempt?.stage === 'draining' }

  begin(): boolean {
    if (this.attempt) return false
    const item = this.pending.find(item => item.attempts < maxAutomaticAttempts)
    if (!item) return false
    item.attempts++
    this.attempt = { report: item.report, stage: 'result' }
    return true
  }

  nextDelivery(userTurn: number): { type: 'tool'; callId: string; report: TaskReport } | { type: 'binary'; report: TaskReport } | undefined {
    if (this.attempt) return
    const item = this.pending.find(item => item.attempts < maxAutomaticAttempts)
    if (!item) return
    const { report } = item
    this.begin()
    if (item.attempts === 1 && report.callId && report.userTurn === userTurn && !this.sentCalls.has(report.callId)) {
      this.sentCalls.add(report.callId)
      return { type: 'tool', callId: report.callId, report }
    }
    return { type: 'binary', report }
  }

  disconnected(): TaskReport | undefined {
    for (const { report } of this.pending) {
      if (report.callId) this.sentCalls.add(report.callId)
    }
    return this.pending.some(item => item.report === this.latest) ? undefined : this.latest
  }

  private remove(report: TaskReport): void {
    const index = this.pending.findIndex(item => item.report === report)
    if (index >= 0) this.pending.splice(index, 1)
  }

  read(): TaskReport | undefined {
    if (!this.attempt) {
      const item = this.pending[0]
      if (!item) return this.latest
      this.attempt = { report: item.report, stage: 'result' }
    }
    return this.attempt.report
  }

  audio(): void {
    if (this.attempt?.stage === 'result') this.attempt.stage = 'audio'
  }

  end(): boolean {
    if (this.attempt?.stage !== 'audio') return false
    this.attempt.stage = 'draining'
    return true
  }

  drained(): boolean {
    if (this.attempt?.stage !== 'draining') return false
    this.remove(this.attempt.report)
    this.interrupt()
    return true
  }

  interrupt(): void {
    this.attempt = undefined
    this.speechPackets = 0
  }
}
