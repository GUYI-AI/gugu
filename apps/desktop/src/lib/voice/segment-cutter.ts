// All lengths are in 100 ms frames.
const MIN = 60
const MAX = 200
/** From here on, a recording that never gets quiet may end a segment at its quietest recent moment. */
const PATIENT = 120
const STALLED_MIN = 40
const HISTORY = 120

/**
 * Ends a dictation segment between words, using only audio already heard.
 * Over 29 public recordings, 9% of cuts at least 12 dB below speech had an error beside them and 26% of louder
 * cuts did. So wait for a drop of 16 dB, accept 12 dB as the segment grows, and cut at 20 seconds regardless.
 */
export class SegmentCutter {
  /** Energy of the 200 ms ending at each of the last 12 seconds of frames. */
  private readonly recent: number[] = []
  private previous = 0
  private length = 0

  /** Adds one frame's mean square. `stalled`: the live preview stopped, and only ending the segment revives it. */
  add(energy: number, stalled: boolean) {
    const level = (energy + this.previous) / 2
    const heard = [...this.recent].sort((a, b) => a - b)
    this.previous = energy
    this.recent.push(level)
    if (this.recent.length > HISTORY) this.recent.shift()
    this.length++
    if (this.length < (stalled ? STALLED_MIN : MIN)) return false
    if (this.length >= MAX) return true
    const drop = stalled ? 12 : 16 - 4 * (this.length - MIN) / (MAX - MIN)
    if (level <= heard[Math.floor(heard.length * 0.6)] * 10 ** (-drop / 10)) return true
    const patience = stalled ? 1 : (this.length - PATIENT) / (MAX - PATIENT)
    return patience >= 0 && level < heard[Math.floor(heard.length * 0.05 * patience)]
  }

  restart() { this.length = 0 }
}
