// guide_* —— 要用时才读的长篇用法。平台提示词只说「有 guide 可查」,正文不进提示词、也不进工具说明:
// 需要它的会话自己来取,不需要的一个字节也不付。

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { AppPicture } from '../../src/session/shared/extensions/app-picture'
import { EXPERT_GUIDE } from './expert-guide'
import { assertMcpToolDescriptionWithinBudget, TOOL_OUTPUT_BYTE_BUDGET } from './mcp-tool-description-budget.mjs'

/** 每篇指南的字节上限 = 一次工具输出的预算(为什么是 8 000 见 @@@tool-output-budget)。 */
export const GUIDE_TOPIC_BYTE_BUDGET = TOOL_OUTPUT_BYTE_BUDGET

/**
 * The App guide, one page a subject (docs/guides/apps), bundled from the docs of this same commit: an agent reads about the
 * interface its own client has, never a newer one. The `apps-*.md` beside them are not part of it: they tell the agents of
 * older clients, which read the repository, where each page went.
 */
const appPages = import.meta.glob(['../../../../docs/guides/apps/**/*.md', '!../../../../docs/guides/apps/apps-*.md'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
/** `docs/guides/apps/ui/menus.md` is the page `apps/ui/menus`, `index.md` is `apps`. */
const topicOf = (path: string) => `apps/${path.slice(path.indexOf('guides/apps/') + 'guides/apps/'.length, -'.md'.length)}`.replace(/\/index$/, '')
export const APP_GUIDE_PAGES: readonly { topic: string; about: string; text: string; picture?: 'look' }[] = Object.entries(appPages)
  // The markers around a generated table (appGuideTables.ts) are for whoever changes the page.
  .map(([path, text]) => ({ topic: topicOf(path), about: text.slice('# '.length, text.indexOf('\n')), text: text.replace(/^<!-- .* -->\n/gm, '') }))
  .map((page) => page.topic === 'apps/ui' ? { ...page, picture: 'look' as const } : page)
  .sort((a, b) => a.topic < b.topic ? -1 : 1)

export const GUIDE_TOPICS: readonly { topic: string; about: string; text: string; picture?: 'look' }[] = [...APP_GUIDE_PAGES, EXPERT_GUIDE]

/**
 * The names guides had before the tree, and the pages that say it now. An old name (a session's memory, an installed App's
 * words) is refused with the new ones, never served.
 */
export const MOVED_TOPICS: Readonly<Record<string, string>> = {
  'apps-agents': 'apps/agents/see',
  'apps-agents-history': 'apps/agents/history',
  'apps-bindings': 'apps/agents/binding, apps/ui/menus',
  'apps-bindings-agent': 'apps/agents/binding',
  'apps-cloud': 'apps/data/cloud, apps/agents/hand-over, apps/agents/follow',
  'apps-credentials': 'apps/data/credentials',
  'apps-editors': 'apps/data/text',
  'apps-files': 'apps/data, apps/data/folder, apps/data/transfer, apps/data/live',
  'apps-folder-rules': 'apps/data/rules',
  'apps-fork': 'apps/publish/fork, apps/publish/market',
  'apps-messages': 'apps/data/messages',
  'apps-page': 'apps/ui/tab, apps/ui/menus, apps/agents/hand-over, apps/agents/notify',
  'apps-page-files': 'apps/computer/browser-page',
  'apps-page-presentation': 'apps/computer/browser-page',
  'apps-picture-feedback': 'apps/computer/screen',
  'apps-programs': 'apps/agents, apps/agents/follow, apps/computer, apps/computer/programs, apps/data/own',
  'apps-projection': 'apps/computer/screen',
  'apps-sessions': 'apps/agents/history',
  'apps-settings': 'apps/ui/settings, apps, apps/agents, apps/computer/programs',
  'apps-surface-decoration': 'apps/computer/surfaces',
  'apps-task-messages': 'apps/computer/browser-page',
  'apps-task-pages': 'apps/computer/browser-page, apps/computer/surfaces, apps/computer/programs',
  'apps-ui': 'apps/ui, apps/ui/components, apps/ui/markdown, apps/publish/check, apps/publish/market',
  'apps-widgets': 'apps/ui/widgets',
  'apps-working-copy': 'apps/data/working-copy',
}

const GUIDE_DESCRIPTIONS = {
  // One tool for the index and the guides (MCP surface review 11-16: guide_topics was 7 calls in 454 sessions).
  guide_read: 'Read one how-to guide in full; without a topic, the guides there are, one line each. `picture: true`: the picture of a page that says it has one, alone.',
} as const

// apps/ui 那张图:这一版的样子,由 main 在隐藏页里现画(extension-look-picture.ts)。只有能开隐藏页的宿主给得出 ——
// 咕咕 server 上是 null,那篇指南就只有字(它的正文本来就自足)。进程级的一件事实,加载会话页模块时定一次(main.ts)。
let lookPicture: (() => Promise<AppPicture>) | null = null

export function setGuideLookPicture(take: (() => Promise<AppPicture>) | null): void {
  lookPicture = take
}

export function registerGuguGuideTools(server: McpServer): void {
  for (const [name, description] of Object.entries(GUIDE_DESCRIPTIONS)) assertMcpToolDescriptionWithinBudget(name, description)
  server.registerTool(
    'guide_read',
    {
      description: GUIDE_DESCRIPTIONS.guide_read,
      inputSchema: z.object({ topic: z.string().min(1).optional(), picture: z.boolean().optional() }).strict(),
    },
    async ({ topic, picture: wanted }) => {
      if (!topic) return { content: [{ type: 'text', text: JSON.stringify(GUIDE_TOPICS.map(({ topic, about }) => ({ topic, about }))) }] }
      const guide = GUIDE_TOPICS.find((entry) => entry.topic === topic)
      if (!guide) throw new Error(MOVED_TOPICS[topic] ? `${topic} is gone: read ${MOVED_TOPICS[topic]}` : `no guide named ${topic}; guide_read without a topic lists them`)
      // @@@picture-on-request - a caller that prints an answer as text prints a picture in it as base64, tens of thousands of
      // tokens that push the page's own words out. So a page is words, and its picture is asked for and answered alone.
      if (!wanted) return { content: [{ type: 'text', text: guide.text }] }
      if (guide.picture !== 'look') throw new Error(`${topic} has no picture`)
      // The picture fails loudly into the answer, never silently: the page still stands on its own.
      const picture = await (lookPicture?.() ?? Promise.reject(new Error('this host draws no pages'))).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)))
      if (picture instanceof Error) return { content: [{ type: 'text', text: `The picture of the look could not be drawn here: ${picture.message}` }] }
      return {
        content: [
          { type: 'text', text: `Picture: ${picture.label}` },
          { type: 'image', data: picture.data, mimeType: picture.mimeType },
        ],
      }
    },
  )
}
