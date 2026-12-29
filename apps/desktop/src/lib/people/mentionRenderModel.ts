// @@@2017 019f64ea 二审终版 —— 群内 @提及寻址的「单重显示」模型:每个路由收件人**恰好一个可见表达**(正文高亮 XOR
// 气泡兜底徽标,绝不两头落空)。背书唯一真源 = 结构化 `to_user_ids`,**不是**用户可手打的 markdown 串。
//
// 机制(治两条破口):
//  · 破口①(伪造):把被路由的 @token 就地包成 `[@Name](marker)`，marker为接收端随机nonce。
//    缓存按完整正文/路由/名字/引用/语言区分；改正文会换nonce。`components.a` 仅当链接匹配本次
//    marker 才渲 mention。用户手打 `[@X](#gg-mention)` / 猜的 nonce → 不匹配 → 中和成纯文本。
//  · 破口②(静默丢):高亮名单**不看注入前 span**,而是把**注入后的最终内容**再解析一遍(survivingMarkedNames),
//    收集真正存活为本次 marker link 的名字 = 渲染真相。`\@X` 注入成 `\[@X](marker)` → 再解析 `\[` 转义 → 无 link →
//    不存活 → 走兜底徽标;渲染侧同源同结论 → 既不误判可高亮、也不静默丢。
//  fallback = 路由对象 − 存活高亮;excludeIds(reply 被回复者)未高亮时不挂徽标(其表达归引用条)。

import { MENTION_ALL_USER_ID, mentionAllName, mentionAllBadge } from '../mention'
import { markdownLiteral } from '@gugu/core/shared/markdownLiteral'
import { displayAgentReferences, findInjectableMentionSpans, injectBackedMentions, type InjectableMentionSpan, survivingMarkedNames, MENTION_MARKER_PREFIX } from '../mentionMdast'

/** 一条消息的渲染模型:注入 nonce marker 后的正文 + 兜底徽标名单。 */
interface MentionRenderModel {
  /** 交给 Markdown 渲染的正文(已把被路由 @token 注入为本次 nonce marker link)。 */
  content: string
  /** Original offsets for replies whose text is displayed literally. */
  selfSpans?: InjectableMentionSpan[]
  /** 路由有、但正文里没有一个能真正渲成高亮的 @token 的对象(兜底徽标:displayName / 「全员」)。 */
  fallbackLabels: string[]
}

/**
 * 从路由真源 `to_user_ids` + 正文 + 本次渲染 `marker`(nonce)构建渲染模型。
 * `nameOf` 解析显示名,解析不到回退裸 id(fail-loud);`excludeIds`(如 reply 被回复者)未高亮时不挂徽标。按 id 去重。
 */
function buildMentionRender(
  body: string,
  toUserIds: string[] | null | undefined,
  opts: { nameOf: (id: string) => string | undefined; aliasOf?: (id: string) => string | null | undefined; excludeIds?: readonly string[]; marker: string; selfName?: string },
): MentionRenderModel {
  const ids = toUserIds ?? []
  const nameOfId = (id: string): string => (id === MENTION_ALL_USER_ID ? mentionAllName() : opts.nameOf(id) ?? id)

  // 候选名 = 全部路由对象的显示名(去重、去空);注入只针对这些名字(背书真源)。
  const candidateNames: string[] = []
  const seenName = new Set<string>()
  for (const id of ids) {
    const name = nameOfId(id)
    if (name && !seenName.has(name)) {
      seenName.add(name)
      candidateNames.push(name)
    }
  }

  const spans = findInjectableMentionSpans(body, candidateNames)
  const content = displayAgentReferences(injectBackedMentions(body, spans, opts.marker, opts.selfName), (id, label) =>
    ids.includes(id) ? `[${markdownLiteral(`@${nameOfId(id)}`)}](${opts.marker})` : markdownLiteral(`@${label}`))
  const surviving = candidateNames.length === 0 || (content === body && !body.includes('#'))
    ? new Set<string>()
    : survivingMarkedNames(content, opts.marker)

  const fallbackLabels: string[] = []
  const exclude = new Set(opts.excludeIds ?? [])
  const seenId = new Set<string>()
  for (const id of ids) {
    if (seenId.has(id)) continue
    seenId.add(id)
    const name = nameOfId(id)
    if (surviving.has(name)) continue // 正文里真高亮 → 单重靠高亮,不挂徽标
    if (!exclude.has(id)) fallbackLabels.push(id === MENTION_ALL_USER_ID ? mentionAllBadge() : opts.aliasOf?.(id) || name) // 高亮不到 → 兜底(只给我看:备注优先)
  }

  const selfSpans = opts.selfName && surviving.has(opts.selfName) ? spans.filter(span => span.name === opts.selfName) : undefined
  return { content, fallbackLabels, selfSpans }
}

// A cache hit reuses its random nonce only for the exact content, routes, names,
// reply exclusion and locale. Editing a forged marker into the body changes the
// key and receives a fresh unpredictable nonce. Streamdown therefore also keeps
// different addressing models apart, without reparsing them on each revisit.
const mentionRenders = new Map<string, MentionRenderModel & { marker: string }>()
const MENTION_CACHE_ENTRIES = 512
const MENTION_CACHE_ENTRY_CHARS = 16_384

export function cachedMentionRender(
  body: string,
  toUserIds: string[] | null | undefined,
  opts: { nameOf: (id: string) => string | undefined; aliasOf?: (id: string) => string | null | undefined; excludeIds?: readonly string[]; locale: string; viewerId?: string },
): MentionRenderModel & { marker: string } {
  const names = new Map((toUserIds ?? []).map(id => [id, opts.nameOf(id)]))
  // Only an explicitly addressed viewer has an entry. A namesake or @all is not enough.
  const selfName = opts.viewerId ? names.get(opts.viewerId) : undefined
  const key = JSON.stringify([body, [...names], (toUserIds ?? []).map(id => opts.aliasOf?.(id) ?? null), opts.excludeIds ?? [], opts.locale, selfName])
  const cached = mentionRenders.get(key)
  if (cached) {
    mentionRenders.delete(key)
    mentionRenders.set(key, cached)
    return cached
  }
  const marker = `${MENTION_MARKER_PREFIX}${crypto.randomUUID()}`
  const model = { ...buildMentionRender(body, toUserIds, { ...opts, nameOf: id => names.get(id), marker, selfName }), marker }
  // Bound both retained entry count and each key/result's combined string size.
  if (key.length + model.content.length <= MENTION_CACHE_ENTRY_CHARS) {
    if (mentionRenders.size >= MENTION_CACHE_ENTRIES) mentionRenders.delete(mentionRenders.keys().next().value!)
    mentionRenders.set(key, model)
  }
  return model
}
