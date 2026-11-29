import type { TeamTopupOrder } from '../shared/team-topup'

/** Only an authenticated order read can finish checkout; a provider redirect is not a receipt. */
export function watchTeamPayment(input: {
  expiresAt: number
  read(): Promise<TeamTopupOrder>
  close(): void
  report(error: unknown): void
}) {
  let stopped = false, timer: ReturnType<typeof setTimeout> | undefined
  function stop() { stopped = true; clearTimeout(timer) }
  function schedule() {
    if (stopped) return
    timer = setTimeout(() => { void check() }, Math.max(0, Math.min(3000, input.expiresAt - Date.now())))
    timer.unref?.()
  }
  async function check() {
    if (stopped) return
    if (Date.now() >= input.expiresAt) { stop(); input.close(); return }
    try {
      const order = await input.read()
      if (!stopped && order.status !== 'pending') { stop(); input.close(); return }
    } catch (cause) { if (!stopped) input.report(cause) }
    schedule()
  }
  schedule()
  return stop
}
