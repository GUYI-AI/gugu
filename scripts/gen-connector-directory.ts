/**
 * The connector directory the market ships with: the GitHub MCP registry, narrowed to the entries in
 * `connector-directory/reviewed.json`.
 *
 * The registry says what exists; it does not say what works (a listed launch command often does not start, and only an
 * `initialize` tells a server that wants a sign-in from an open one). So an entry ships once it is reviewed: its remote
 * address answered, or its `command` started a server. The registry supplies the facts that move (name, stars, address,
 * variables); a new entry is listed by this script and left out until it is added to the review file.
 *
 * Usage: `tsx scripts/gen-connector-directory.ts [--registry <snapshot.json>]`
 */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

type Variable = { name: string; isRequired?: boolean; isSecret?: boolean; value?: string }
type Server = {
  name: string
  title?: string
  description?: string
  remotes?: { type: string; url: string; headers?: Variable[] }[]
  packages?: { environmentVariables?: Variable[] }[]
  repo?: string
  gh?: {
    nameWithOwner?: string
    displayName?: string
    stargazerCount?: number
    license?: string
    pushedAt?: string
    preferredImage?: string
    ownerAvatarUrl?: string
    isInOrganization?: boolean
  }
}
/** `skip`: reviewed and not listed, with the reason (a sign-in that cannot be reached, or that takes no new client). */
type Reviewed = { server: string; category: string; zh: string; login?: boolean; command?: string[]; env?: string[]; skip?: string }

const REGISTRY = 'https://api.mcp.github.com/v0.1/servers'
const SECRET = /key|token|secret|password|authorization/i

async function fetchRegistry(): Promise<Server[]> {
  const servers: Server[] = []
  let cursor = ''
  do {
    const response = await fetch(`${REGISTRY}?limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
      { headers: { 'User-Agent': 'registry-client' } })
    if (!response.ok) throw new Error(`Registry answered ${response.status}`)
    const page = await response.json() as {
      servers: { server: Server & { repository?: { url?: string }; _meta?: unknown }; _meta?: unknown }[]
      metadata?: { nextCursor?: string; next_cursor?: string }
    }
    for (const { server, _meta } of page.servers) {
      const meta = (server._meta ?? _meta) as Record<string, { github?: Server['gh'] }> | undefined
      servers.push({ ...server, repo: server.repository?.url, gh: meta?.['io.modelcontextprotocol.registry/publisher-provided']?.github })
    }
    cursor = page.metadata?.nextCursor ?? page.metadata?.next_cursor ?? ''
  } while (cursor)
  return servers
}

/** A project's own logo, else its organisation's avatar. A person's photo would read as a contact: monogram instead. */
function iconOf(github: Server['gh']): string | undefined {
  const image = github?.preferredImage
  if (image && image !== github.ownerAvatarUrl && !image.includes('avatars.githubusercontent.com')) return image
  if (!github?.isInOrganization || !github.ownerAvatarUrl) return undefined
  // The avatar's own address, which another origin may read: `github.com/<owner>.png` redirects to it without saying so.
  const avatar = new URL(github.ownerAvatarUrl)
  avatar.searchParams.set('s', '96')
  return avatar.href
}

/** What the launch of a local server asks for: what the registry marks required or secret, and what review found it needs. */
function envOf(server: Server, needed: readonly string[]) {
  const declared = new Map((server.packages ?? []).flatMap((item) => item.environmentVariables ?? []).map((item) => [item.name, item]))
  const names = [...declared.values()].filter((item) => item.isRequired || item.isSecret).map((item) => item.name)
  const asked = [...new Set([...needed, ...names])].map((name) => ({
    name,
    secret: declared.get(name)?.isSecret || SECRET.test(name) || undefined,
    required: needed.includes(name) || declared.get(name)?.isRequired || undefined
  }))
  return asked.length ? asked : undefined
}

/** The library carries one header of an http server, `Authorization`; its template says where a pasted value goes. */
function remoteOf(server: Server, login: boolean) {
  const remote = server.remotes?.find((item) => item.type === 'streamable-http')
  if (!remote) return undefined
  const header = login ? undefined : remote.headers?.find((item) => item.name === 'Authorization')
  return { url: remote.url, authorization: header && { format: header.value } }
}

async function main(): Promise<void> {
  const flag = process.argv.indexOf('--registry')
  const registry = flag > 0 ? JSON.parse(await readFile(process.argv[flag + 1]!, 'utf8')) as Server[] : await fetchRegistry()
  const reviewed = JSON.parse(await readFile(resolve('scripts/connector-directory/reviewed.json'), 'utf8')) as Record<string, Reviewed>
  const entries = []
  const unreviewed: string[] = []
  for (const server of registry) {
    const review = reviewed[server.name]
    if (!review) {
      unreviewed.push(server.name)
      continue
    }
    if (review.skip) continue
    const repo = server.gh?.nameWithOwner ?? server.repo?.replace(/^https:\/\/github\.com\//, '') ?? server.name
    const remote = review.command ? undefined : remoteOf(server, !!review.login)
    if (!review.command && !remote) {
      console.warn(`Left out, its remote address is gone: ${server.name}`)
      continue
    }
    entries.push({
      id: server.name,
      server: review.server,
      name: server.title || server.gh?.displayName || server.name.split('/').at(-1)!,
      category: review.category,
      zh: review.zh,
      en: server.description ?? '',
      stars: server.gh?.stargazerCount ?? 0,
      license: server.gh?.license || undefined,
      pushed: server.gh?.pushedAt?.slice(0, 10),
      repo,
      icon: iconOf(server.gh),
      login: review.login,
      ...remote,
      ...(review.command ? { command: review.command, env: envOf(server, review.env ?? []) } : {})
    })
  }
  entries.sort((a, b) => b.stars - a.stars || a.id.localeCompare(b.id))
  await writeFile(resolve('apps/desktop/src/components/connections/connector-directory.generated.json'),
    `[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`)
  console.log(`${entries.length} entries; ${unreviewed.length} in the registry and not reviewed`)
  for (const name of unreviewed.slice(0, 50)) console.log(`  ${name}`)
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
