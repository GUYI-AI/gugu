// The connector directory's generated entries, and what adding one puts in the MCP library.
import { describe, expect, it } from 'vitest'
import {
  directoryFields, directoryNeeds, directoryServer, offeredEntries, searchDirectory, type DirectoryEntry,
} from '@/components/connections/connector-directory'
import added from '@/components/connections/connector-directory.added.json'
import generated from '@/components/connections/connector-directory.generated.json'
import { libraryMcpServerSchema } from '@shared/mcp-library'

const entry = (more: Partial<DirectoryEntry>): DirectoryEntry => ({
  id: 'x/y', server: 'y', name: 'Y', category: 'dev', zh: '查文档', en: 'Read docs', stars: 1, repo: 'x/y', ...more,
})
const filled = (item: DirectoryEntry) => Object.fromEntries(directoryFields(item).map((field) => [field.key, 'v']))

describe('the shipped directory', () => {
  it('turns every entry into a server the library accepts, each under its own name', () => {
    const entries = [...generated, ...added] as DirectoryEntry[]
    expect(entries.length).toBeGreaterThan(1000)
    expect(new Set(entries.map((item) => item.server)).size).toBe(entries.length)
    for (const item of entries) {
      const server = libraryMcpServerSchema.parse(directoryServer(item, filled(item)))
      // Nothing is left to be filled in by the server itself.
      expect(`${server.url ?? ''} ${server.args?.join(' ') ?? ''} ${server.headers?.Authorization ?? ''}`, item.id).not.toMatch(/\{[^}]+\}/)
    }
  })

  // A phone keeps an icon only when its site lets another origin read it; `github.com/<owner>.png` does not.
  it('names an organisation’s avatar by the avatar’s own address', () => {
    const redirected = (generated as DirectoryEntry[]).filter((item) => /^https:\/\/github\.com\/[^/]+\.png/.test(item.icon ?? ''))
    expect(redirected.map((item) => item.id)).toEqual([])
  })
})

describe('what adding an entry asks for and writes', () => {
  it('puts a pasted key where the header template says, without doubling its scheme', () => {
    const item = entry({ url: 'https://a.example/mcp', authorization: { format: 'Bearer {token}' } })
    expect(directoryNeeds(item)).toBe('key')
    expect(directoryServer(item, { token: ' Bearer abc ' }).headers).toEqual({ Authorization: 'Bearer abc' })
  })

  it('sends a bare key as a bearer token when the registry gives no template', () => {
    const item = entry({ url: 'https://a.example/mcp', authorization: {} })
    expect(directoryServer(item, { Authorization: 'abc' }).headers).toEqual({ Authorization: 'Bearer abc' })
    expect(directoryServer(item, { Authorization: 'Token abc' }).headers).toEqual({ Authorization: 'Token abc' })
  })

  it('marks a web sign-in entry as one, with no header of its own', () => {
    const item = entry({ url: 'https://a.example/mcp', login: true })
    expect(directoryNeeds(item)).toBeUndefined()
    expect(directoryServer(item, {})).toEqual({
      name: 'y', transport: 'http', url: 'https://a.example/mcp', auth: 'oauth', enabledByDefault: true,
    })
  })

  it('fills the address and the launch arguments', () => {
    expect(directoryServer(entry({ url: 'https://{host}/mcp' }), { host: 'a.example' }).url).toBe('https://a.example/mcp')
    const local = entry({ command: ['npx', '-y', 'pkg', '{directory}'] })
    expect(directoryNeeds(local)).toBe('config')
    expect(directoryServer(local, { directory: '/work/notes' })).toMatchObject({ command: 'npx', args: ['-y', 'pkg', '/work/notes'] })
  })

  it('passes a container the variables that were filled, and only those', () => {
    const item = entry({ command: ['docker', 'run', '-i', '--rm', 'img'], env: [{ name: 'A', required: true }, { name: 'B_TOKEN', secret: true }] })
    expect(directoryServer(item, { A: '1', B_TOKEN: '' })).toMatchObject({ args: ['run', '-e', 'A', '-i', '--rm', 'img'], env: { A: '1' } })
  })
})

describe('searching the directory', () => {
  const entries = [
    entry({ id: 'a/notion', server: 'notion', name: 'Notion' }),
    entry({ id: 'b/sign', server: 'sign', name: 'Sign in', login: true }),
    entry({ id: 'c/more-docs', server: 'more-docs', name: 'More docs' }),
    entry({ id: 'd/docs', server: 'docs', name: 'Docs' }),
  ]
  it('leaves out what a built-in covers', () => {
    expect(offeredEntries(entries, [{ id: 'notion', name: 'Notion' }]).map((item) => item.server)).toEqual(['sign', 'more-docs', 'docs'])
  })
  it('matches every word and puts the name match first', () => {
    expect(searchDirectory(entries, 'docs').map((item) => item.server)[0]).toBe('docs')
    expect(searchDirectory(entries, 'docs 查').map((item) => item.server)).toContain('more-docs')
    expect(searchDirectory(entries, 'docs zzz')).toEqual([])
  })
  it('does not match the registry id, which the person never sees', () => {
    const entries = [entry({ id: 'io.github.someone/mail', server: 'mail', name: 'Mail' }), entry({ id: 'x/gh', server: 'gh', name: 'GitHub tools' })]
    expect(searchDirectory(entries, 'github').map((item) => item.server)).toEqual(['gh'])
  })
})
