/**
 * Reference, never copy: a harness's sign-in stays in the person's own configuration root. Gugu reads the
 * current access token from there and, when it is about to expire, has the official CLI refresh it in that
 * same root, one refresh at a time across every Gugu process (`serialize` holds the shared lease).
 * Each harness supplies how to read its sign-in (`project`), when it needs renewing (`needsRefresh`) and how
 * its CLI renews it (`refresh`); the queue, the re-read after admission and revocation memory live here.
 */
export function createNativeCredentialAuthority({
  read, project, needsRefresh, refresh, serialize, now = Date.now,
  isRevoked = () => false, unusable = () => new Error('The native sign-in was not renewed'),
}) {
  let pending = null
  let revoked = null
  return async function access({ useToken = false, unauthorizedToken } = {}) {
    const original = await read()
    if (!original) return null
    const before = project(original)
    if (revoked?.token === before.accessToken) throw revoked.error
    revoked = null
    if (!useToken) return before
    const needs = (source, view) => needsRefresh(source, now()) || unauthorizedToken === view.accessToken
    if (!needs(original, before)) return before
    if (pending) return pending
    const work = serialize(async () => {
      // Read after admission too: another CLI may have refreshed while we waited.
      const current = await read()
      const view = project(current)
      if (!needs(current, view)) return view
      let failure
      let skipped = false
      try { skipped = await refresh({ accessToken: view.accessToken }) === 'skipped' } catch (error) { failure = error }
      const updated = project(await read())
      if (updated.accessToken !== view.accessToken && (updated.expiresAt === undefined || updated.expiresAt > now())) return updated
      // The harness's own CLI holds the refresh: never contend. A token that is still valid is used as is.
      if (skipped && (updated.expiresAt === undefined || updated.expiresAt > now())) return updated
      if (failure instanceof Error && isRevoked(failure)) revoked = { token: view.accessToken, error: failure }
      // RPC success/account presence is not evidence that refresh/persistence succeeded.
      throw failure ?? unusable()
    })
    pending = work
    try { return await work }
    finally { if (pending === work) pending = null }
  }
}
