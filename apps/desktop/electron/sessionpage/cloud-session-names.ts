/**
 * One flight for the three times the tasks take their agents' cloud names: the session host booted
 * (sessionpage-ready-stages), the account changed (runtime-auth-provider), and the window's account log said one of my
 * agents changed or my list was read whole (main.ts `ownedAgentsChanged`, @@@owned-agents-changed). A burst needs one trailing adoption.
 */
export function createCloudSessionNameAdopter({ adopt, failed }: {
  adopt: () => Promise<void>
  failed: (error: unknown) => void
}): () => Promise<void> {
  let flight: { again: boolean; promise: Promise<void> } | null = null
  return function refresh(): Promise<void> {
    if (flight) {
      flight.again = true
      return flight.promise
    }
    const state = { again: false, promise: null as unknown as Promise<void> }
    flight = state
    state.promise = (async () => {
      do {
        state.again = false
        try { await adopt() } catch (error) { failed(error) }
      } while (state.again)
    })().finally(() => { flight = null })
    return state.promise
  }
}
