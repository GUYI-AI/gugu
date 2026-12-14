declare const __GUGU_ANDROID_CHANGELOG_URL__: string

/** Android release notes are published with CORS support for the HTTPS renderer. */
export async function fetchAndroidChangelog(): Promise<unknown> {
  const url = typeof __GUGU_ANDROID_CHANGELOG_URL__ === 'string' ? __GUGU_ANDROID_CHANGELOG_URL__ : ''
  if (!url) throw new Error('This build has no Android release notes feed')
  const response = await fetch(url, { cache: 'no-cache' })
  if (!response.ok) throw new Error(`Release notes feed: HTTP ${response.status}`)
  return response.json()
}
