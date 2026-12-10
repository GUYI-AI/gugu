// guide_* —— 要用时才读的长篇用法。平台提示词只说「有 guide 可查」,正文不进提示词、也不进工具说明:
// 需要它的会话自己来取,不需要的一个字节也不付。

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { APP_GUIDE_TOPICS } from '../../src/session/shared/extensions/authoring-guide'
import type { AppPicture } from '../../src/session/shared/extensions/extension-check'
import { EXPERT_GUIDE } from './expert-guide'
import { assertMcpToolDescriptionWithinBudget, TOOL_OUTPUT_BYTE_BUDGET } from './mcp-tool-description-budget.mjs'

/** 每篇指南的字节上限 = 一次工具输出的预算(为什么是 8 000 见 @@@tool-output-budget)。 */
export const GUIDE_TOPIC_BYTE_BUDGET = TOOL_OUTPUT_BYTE_BUDGET

/**
 * The App interface reference, bundled from the docs of this same commit: an agent reads about the interface its own
 * client has, never a newer one. The files stay in docs/guides/apps because released clients link to them there.
 */
const referencePages = import.meta.glob('../../../../docs/guides/apps/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
export const APP_REFERENCE_TOPICS: readonly { topic: string; about: string; text: string }[] = Object.entries(referencePages)
  .map(([path, text]) => ({ topic: path.slice(path.lastIndexOf('/') + 1, -'.md'.length), about: text.slice('# '.length, text.indexOf('\n')), text }))

export const GUIDE_TOPICS: readonly { topic: string; about: string; text: string; picture?: 'look' }[] = [...APP_GUIDE_TOPICS, ...APP_REFERENCE_TOPICS, EXPERT_GUIDE]

/** Topics that left guide_read, so an agent remembering one learns where it went. */
const GUIDE_MOVED: Readonly<Record<string, string>> = {
  widgets: 'It is now apps-widgets',
  ...Object.fromEntries(['apps-assistant', 'apps-bindings-manage', 'apps-bindings-assistant', 'apps-bindings-phone']
    .map((topic) => [topic, 'It retired with the personal assistant (12-01); the binding is apps-bindings'])),
  'apps-together': 'It is now part of apps',
  visuals: 'Its rules are in your instructions',
}

const GUIDE_DESCRIPTIONS = {
  // One tool for the index and the guides (MCP surface review 11-16: guide_topics was 7 calls in 454 sessions).
  guide_read: 'Read one how-to guide in full; without a topic, the guides there are, one line each.',
} as const

// apps-ui 那张图:这一版的样子,由 main 在隐藏页里现画(extension-look-picture.ts)。只有能开隐藏页的宿主给得出 ——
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
      inputSchema: z.object({ topic: z.string().min(1).optional() }).strict(),
    },
    async ({ topic }) => {
      if (!topic) return { content: [{ type: 'text', text: JSON.stringify(GUIDE_TOPICS.map(({ topic, about }) => ({ topic, about }))) }] }
      const guide = GUIDE_TOPICS.find((entry) => entry.topic === topic)
      if (!guide) throw new Error(`no guide named ${topic}; guide_read without a topic lists them${GUIDE_MOVED[topic] ? `. ${GUIDE_MOVED[topic]}` : ''}`)
      if (guide.picture !== 'look' || !lookPicture) return { content: [{ type: 'text', text: guide.text }] }
      // The picture fails loudly into the answer, never silently: the text still stands on its own.
      const picture = await lookPicture().catch((error: unknown) => error instanceof Error ? error : new Error(String(error)))
      if (picture instanceof Error) {
        return { content: [{ type: 'text', text: `${guide.text}\n(The picture of the look could not be drawn here: ${picture.message})` }] }
      }
      return {
        content: [
          { type: 'text', text: guide.text },
          { type: 'text', text: `Picture: ${picture.label}` },
          { type: 'image', data: picture.data, mimeType: picture.mimeType },
        ],
      }
    },
  )
}
