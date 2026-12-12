/**
 * The signed-in account's access token, read on the main-process side. sessionpage-platform-ipc.ts sets the same reader it
 * hands the session page, at the same moment, so both sides have one way of asking and one notion of "not signed in".
 * `null` = not signed in, or not wired yet.
 */
type AccessTokenReader = () => Promise<string | null>

let readAccessToken: AccessTokenReader | null = null

export function setAccountAccessTokenSource(reader: AccessTokenReader): void {
  readAccessToken = reader
}

export async function currentAccountAccessToken(): Promise<string | null> {
  return readAccessToken ? await readAccessToken() : null
}
