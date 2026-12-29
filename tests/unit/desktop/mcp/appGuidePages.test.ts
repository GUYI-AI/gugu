// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, it } from 'vitest'
import { HOST_ELEMENTS } from '../../../../apps/desktop/src/session/app-runtime/ui/ui-elements'
import { EXTENSION_TOOL_CONFINEMENT_API_VERSION } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'
import { APP_TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-app-tool'
import { APP_GUIDE_PAGES, GUIDE_TOPIC_BYTE_BUDGET, GUIDE_TOPICS, MOVED_TOPICS, registerGuguGuideTools, setGuideLookPicture } from '../../../../apps/desktop/electron/mcp/gugu-guide-tool'
import { apiMembers, pageFiles, PAGES_DIR, readPage, tablesIn, topicOfPage, withTables } from './appGuideTables'

// The App guide pages against the code they teach: their interface tables are what the code says, what the code offers is on
// a page, and every page they name is there. Their examples run in appGuideExamples.test.ts. A new element, attribute, token or
// class with no words for it turns this red.

const pages = pageFiles().map((file) => ({ file, topic: topicOfPage(file), text: readPage(file) }))
const page = (topic: string) => pages.find((entry) => entry.topic === topic)!.text

/** The look's own classes and roles, as ui.css selects them. */
function lookMarkup(): string[] {
  const css = readFileSync(join(__dirname, '../../../../apps/desktop/src/session/app-runtime/ui/ui.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@font-face \{[^}]*\}/g, '')
  const selectors = [...css.matchAll(/([^{};]+)\{/g)].map(([, selector]) => selector!).filter((selector) => !selector.trim().startsWith('@')).join('\n')
  return [...new Set([...selectors.matchAll(/\.[a-z][a-z-]*/g), ...selectors.matchAll(/role='[a-z]+'/g)].map(([found]) => found.replaceAll("'", '"')))].sort()
}

describe('App guide pages', () => {
  it.each(pages)('$topic: its tables are what the code says (`vitest --update` rewrites them)', async ({ file, text }) => {
    await expect(withTables(text)).toMatchFileSnapshot(join(PAGES_DIR, file))
  })

  it('explains App typography in words instead of exposing CSS arithmetic', () => {
    const { text } = APP_GUIDE_PAGES.find(({ topic }) => topic === 'apps/ui')!
    expect(text).toContain('caption 12px (follows the phone’s system text size)')
    expect(text).toContain('heading 20px (grows more gently with the phone’s system text size)')
    expect(text).not.toMatch(/calc\(.*--(?:text|title)-scale/)
  })

  it.each([...GUIDE_TOPICS])('$topic: fits one tool answer', ({ text }) => {
    expect(text.startsWith('# ')).toBe(true)
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(GUIDE_TOPIC_BYTE_BUDGET)
  })

  it('guide_read serves every page, `apps` first, without the markers of its tables', () => {
    expect(APP_GUIDE_PAGES.map(({ topic }) => topic)).toEqual(pages.map(({ topic }) => topic).sort())
    expect(GUIDE_TOPICS[0]!.topic).toBe('apps')
    expect(APP_GUIDE_PAGES.filter(({ text }) => text.includes('<!-- ')).map(({ topic }) => topic)).toEqual([])
    expect(APP_GUIDE_PAGES.filter(({ picture }) => picture).map(({ topic }) => topic)).toEqual(['apps/ui'])
  })

  it('the pages older clients read say where each went, by its path in the repository', () => {
    const old = readdirSync(PAGES_DIR).filter((name) => name.startsWith('apps-'))
    expect(old).toContain('apps-agents.md')
    for (const name of old) {
      const text = readFileSync(join(PAGES_DIR, name), 'utf8')
      expect(text, name).toMatch(/^Moved to \[docs\/guides\/apps\/.*\.\n$/)
      for (const [, path, link] of text.matchAll(/\[docs\/guides\/apps\/([\w/-]+\.md)\]\(([\w/-]+\.md)\)/g)) {
        expect(link, name).toBe(path)
        expect(pageFiles(), name).toContain(path)
      }
    }
  })

  it('guide_read answers a page in words, and its picture alone when asked', async () => {
    const server = new McpServer({ name: 'guide', version: '1.0.0' })
    registerGuguGuideTools(server)
    const client = new Client({ name: 'agent', version: '1.0.0' })
    const [near, far] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(far), client.connect(near)])
    const read = async (args: Record<string, unknown>) => (await client.callTool({ name: 'guide_read', arguments: args })).content as { type: string; text?: string }[]
    setGuideLookPicture(async () => ({ data: 'cGljdHVyZQ==', mimeType: 'image/png', label: 'the look' }) as never)
    try {
      expect((await read({ topic: 'apps/ui' })).map(({ type }) => type)).toEqual(['text'])
      expect((await read({ topic: 'apps/ui', picture: true })).map(({ type, text }) => text ?? type)).toEqual(['Picture: the look', 'image'])
    } finally { setGuideLookPicture(null) }
    expect((await read({ topic: 'apps/ui', picture: true }))[0]!.text).toContain('could not be drawn here')
    await client.close()
  })

  it('guide_read refuses a name from before the tree with the pages that say it now', async () => {
    const old = readdirSync(PAGES_DIR).filter((name) => name.startsWith('apps-')).map((name) => name.slice(0, -'.md'.length))
    // Five were never files: the clients before the tree carried them.
    expect(Object.keys(MOVED_TOPICS).sort()).toEqual([...old, 'apps-files', 'apps-fork', 'apps-page', 'apps-programs', 'apps-ui'].sort())
    for (const name of old) {
      const links = [...readFileSync(join(PAGES_DIR, `${name}.md`), 'utf8').matchAll(/\]\(([\w/-]+\.md)\)/g)].map(([, path]) => topicOfPage(path!))
      expect(MOVED_TOPICS[name], name).toBe(links.join(', '))
    }
    const server = new McpServer({ name: 'guide', version: '1.0.0' })
    registerGuguGuideTools(server)
    const client = new Client({ name: 'agent', version: '1.0.0' })
    const [near, far] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(far), client.connect(near)])
    const read = async (topic: string) => await client.callTool({ name: 'guide_read', arguments: { topic } }) as { isError?: boolean; content: { text: string }[] }
    expect(await read('apps-fork')).toMatchObject({ isError: true, content: [{ text: 'apps-fork is gone: read apps/publish/fork, apps/publish/market' }] })
    for (const name of Object.keys(MOVED_TOPICS)) {
      const { isError, content } = await read(name)
      expect(isError, name).toBe(true)
      for (const topic of content[0]!.text.split(': read ')[1]!.split(', ')) expect((await read(topic)).isError, `${name} → ${topic}`).toBeFalsy()
    }
    await client.close()
  })

  it('every call and tool the words name is there', () => {
    const all = pages.map(({ text }) => text).join('\n')
    const members = [...apiMembers().keys()]
    const named = [...new Set([...all.matchAll(/\bgugu\.([a-z]\w*(?:\.[a-z]\w*)?)\(/g)].map(([, name]) => name!))]
    expect(named.filter((name) => !members.includes(name))).toEqual([])
    expect(APP_TOOL_DEFS.map(({ name }) => name).filter((name) => !all.includes(`\`${name}`))).toEqual([])
  })

  it.each(pages)('$topic: every page it names is there', ({ text }) => {
    const named = [...text.matchAll(/`(apps(?:\/[a-z-]+)*)`/g)].map(([, name]) => name!)
    expect(named.filter((name) => !pages.some(({ topic }) => topic === name))).toEqual([])
  })

  it('each table is on one page', () => {
    const tables = pages.flatMap(({ text }) => tablesIn(text))
    expect(tables).toEqual(expect.arrayContaining(['elements', 'tokens']))
    expect(new Set(tables).size).toBe(tables.length)
  })

  it('every class and role the look styles is on apps/ui', () => {
    const markup = lookMarkup()
    expect(markup).toEqual(expect.arrayContaining(['.card', '.primary', 'role="tab"']))
    expect(markup.filter((name) => !page('apps/ui').includes(name))).toEqual([])
  })

  it('the tools\' limits are dated as the code dates them', () => {
    expect(page('apps/computer/programs')).toContain(`API ${EXTENSION_TOOL_CONFINEMENT_API_VERSION}:`)
  })

  it('turns red for an element with no words on its page', () => {
    const more = { ...HOST_ELEMENTS, 'gugu-badge': { says: 'a count', attributes: {} } }
    expect(withTables(page('apps/ui/components'), more)).not.toBe(page('apps/ui/components'))
  })
})
