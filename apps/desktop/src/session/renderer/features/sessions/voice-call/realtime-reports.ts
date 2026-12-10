export interface TaskReport {
  id: string
  task: string
  output: string
}

/** Keep delivery separate from the conversational turn and retain results for follow-ups. */
export class RealtimeReports {
  private readonly pending: TaskReport[] = []
  private latest?: TaskReport
  private attempt?: { report: TaskReport; stage: 'cue' | 'result' | 'audio' | 'draining' }

  enqueue(report: TaskReport): void {
    this.latest = report
    this.pending.push(report)
  }

  get needsReport(): boolean { return this.pending.length > 0 && !this.attempt }
  get active(): boolean { return this.attempt !== undefined }

  begin(): boolean {
    const report = this.pending[0]
    if (!report || this.attempt) return false
    this.attempt = { report, stage: 'cue' }
    return true
  }

  read(): TaskReport | undefined {
    if (!this.attempt) {
      if (!this.begin()) return this.latest
    }
    const attempt = this.attempt!
    if (attempt.stage === 'cue') attempt.stage = 'result'
    return attempt.report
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
    this.pending.shift()
    this.attempt = undefined
    return true
  }

  interrupt(): void { this.attempt = undefined }
}
