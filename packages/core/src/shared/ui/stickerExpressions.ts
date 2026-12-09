import { REACTIONS } from './reactionCatalog.ts'
import { DEFAULT_STICKERS, DEFAULT_STICKER_CREDIT, type DefaultSticker } from './defaultStickerPack.ts'

export const STICKER_CATALOG_VERSION = 'twemoji14-1'
export type StickerMood = 'work' | 'mood' | 'celebration'
export type StickerFormat = 'image' | 'marker'

const details: Readonly<Record<string, { mood: StickerMood; tags: readonly string[] }>> = {
  'on-it': { mood: 'work', tags: ['watching', 'reading', 'looking', 'eyes', 'in progress', '在看', '关注', '进行中'] },
  like: { mood: 'mood', tags: ['good', 'approve', 'agree', 'thumbs up', '点赞', '同意', '认可'] },
  celebrate: { mood: 'celebration', tags: ['party', 'congratulations', 'yay', '耶', '恭喜', '成功'] },
  thinking: { mood: 'work', tags: ['hmm', 'question', 'pondering', 'consider', '想想', '斟酌', '疑惑'] },
  thanks: { mood: 'mood', tags: ['thank you', 'grateful', 'gratitude', '多谢', '谢谢', '感激'] },
  love: { mood: 'mood', tags: ['heart', 'affection', 'appreciation', '喜欢', '爱你', '爱心'] },
  laugh: { mood: 'mood', tags: ['funny', 'lol', 'joke', '笑死', '好笑', '哈哈'] },
  launch: { mood: 'celebration', tags: ['ship', 'rocket', 'deploy', 'release', '上线', '发射', '发布'] },
  done: { mood: "work", tags: ["complete", "resolved", "pass", "done", "通过", "完成", "搞定"] },
  hold: { mood: "work", tags: ["wait", "hold", "pending", "稍后", "等待", "等会儿"] },
  ack: { mood: "work", tags: ["ok", "confirmed", "acknowledged", "收到", "好的", "明白"] },
  question: { mood: "work", tags: ["question", "unknown", "unclear", "疑问", "确认一下", "不懂"] },
  blocked: { mood: "work", tags: ["blocked", "incorrect", "declined", "拦住", "不通过", "错误", "失败"] },
  smile: { mood: "mood", tags: ["nice", "smile", "微笑", "和善", "满意"] },
  happy: { mood: "mood", tags: ["happy", "delighted", "grin", "开心", "快乐"] },
  adore: { mood: "mood", tags: ["adore", "lovely", "heart eyes", "好喜欢", "爱了", "心动"] },
  wink: { mood: "mood", tags: ["wink", "tease", "just kidding", "开玩笑", "眨眼"] },
  cool: { mood: "mood", tags: ["cool", "sunglasses", "帅", "酷", "真行"] },
  surprise: { mood: "mood", tags: ["surprise", "unexpected", "wow", "震惊", "意外", "惊讶"] },
  sad: { mood: "mood", tags: ["sad", "sorry", "tears", "难过", "可惜", "抱歉"] },
  cry: { mood: "mood", tags: ["cry", "sobbing", "pain", "大哭", "破防", "流泪"] },
  hilarious: { mood: "mood", tags: ["rofl", "rolling", "笑翻", "地上打滚", "爆笑"] },
  phew: { mood: "mood", tags: ["phew", "relief", "awkward", "尴尬", "汗颜", "松一口气"] },
  perfect: { mood: "celebration", tags: ["perfect", "hundred", "score", "一百分", "满分", "太棒"] },
  fire: { mood: "celebration", tags: ["fire", "hot", "trending", "火热", "爆火", "燃"] },
  applause: { mood: "celebration", tags: ["applause", "bravo", "clap", "掌声", "鼓掌", "好样"] },
}

export const STICKER_MOODS = ['work', 'mood', 'celebration'] as const

export type BuiltInExpression = DefaultSticker & {
  readonly catalogId: string
  readonly mood: StickerMood
  readonly tags: readonly string[]
}

export const BUILT_IN_EXPRESSIONS: readonly BuiltInExpression[] = DEFAULT_STICKERS.map(item => ({
  ...item, ...details[item.id], catalogId: `${STICKER_CATALOG_VERSION}:${item.id}`,
}))

export function normalizeExpressionQuery(query: string): string {
  return query.normalize('NFKC').trim().toLocaleLowerCase('en-US').replace(/\s+/g, ' ')
}

/** Keep name/codepoint discovery, then match curated whole aliases against the Unicode set. */
export function searchComposerEmoji(query: string, mood?: StickerMood, visible?: ReadonlySet<string>): readonly string[] {
  const needle = normalizeExpressionQuery(query)
  const eligible = REACTIONS.filter(item => (!visible || visible.has(item.emoji))
    && (!mood || (item.kind === 'status' ? 'work' : 'mood') === mood))
  const named = eligible.filter(item =>
    [item.emoji, item.en, item.zh].some(term => normalizeExpressionQuery(term).includes(needle)),
  )
  if (!needle || named.length) return named.map(item => item.emoji)

  const aliases = new Set(BUILT_IN_EXPRESSIONS
    .filter(sticker => sticker.tags.some(tag => normalizeExpressionQuery(tag) === needle))
    .map(sticker => sticker.emoji))
  return eligible.filter(item => aliases.has(item.emoji)).map(item => item.emoji)
}

export function searchBuiltInExpressions({ query = '', mood, limit = BUILT_IN_EXPRESSIONS.length }: { query?: string; mood?: StickerMood; limit?: number } = {}): BuiltInExpression[] {
  const normalized = normalizeExpressionQuery(query.slice(0, 160))
  const tokens = normalized ? normalized.split(' ') : []
  return BUILT_IN_EXPRESSIONS.flatMap(entry => {
    if (mood && entry.mood !== mood) return []
    const terms = [entry.id, entry.emoji, entry.en, entry.zh, ...entry.tags].map(normalizeExpressionQuery)
    if (tokens.some(token => !terms.some(term => term.includes(token)))) return []
    return [{ entry, score: terms.includes(normalized) ? 2 : terms.some(term => term.startsWith(normalized)) ? 1 : 0 }]
  }).sort((a, b) => b.score - a.score).slice(0, Math.min(BUILT_IN_EXPRESSIONS.length, Math.max(1, Math.trunc(limit) || BUILT_IN_EXPRESSIONS.length))).map(({ entry }) => entry)
}

/** A model sees searchable metadata and a versioned handle, not the bytes, URLs, or a user's personal shelf. */
export function stickerCatalogOutput(args: { query?: string; mood?: StickerMood; limit?: number; offset?: number } = {}) {
  const candidates = searchBuiltInExpressions({ query: args.query })
  const query = normalizeExpressionQuery(args.query?.slice(0, 160) ?? '')
  // An exact term expresses intent before mood filtering: "通过" must not suggest "不通过".
  // A mood that excludes every exact match returns nothing, not a weaker substring.
  const exact = query ? candidates.filter(entry =>
    [entry.id, entry.emoji, entry.en, entry.zh, ...entry.tags].some(term => normalizeExpressionQuery(term) === query),
  ) : []
  const scope = exact.length ? exact : candidates
  const matches = args.mood ? scope.filter(entry => entry.mood === args.mood) : scope
  const limit = Math.min(20, Math.max(1, args.limit ?? 12))
  const offset = Math.max(0, Math.min(matches.length, args.offset ?? 0))
  return {
    catalog_version: STICKER_CATALOG_VERSION,
    pack: { art: DEFAULT_STICKER_CREDIT.label, license: DEFAULT_STICKER_CREDIT.license },
    matching: matches.length,
    next_offset: offset + limit < matches.length ? offset + limit : null,
    items: matches.slice(offset, offset + limit).map(({ catalogId, emoji, en, zh, mood, tags }) => ({ sticker_id: catalogId, emoji, en, zh, mood, tags })),
  }
}

export const STICKER_CATALOG_TOOL_DESCRIPTION = 'Find a built-in sticker for a chat you are in. Search by Chinese or English wording or mood. This is read-only and never lists anyone’s personal library. Look up an image when requested; lookup never posts.'

/** Explicit, readable in old clients, and never parsed as a command. */
export function stickerMarker(sticker: Pick<DefaultSticker, 'emoji' | 'en' | 'zh'>, locale?: string): string {
  const name = locale?.startsWith('zh') ? sticker.zh : sticker.en
  return `${sticker.emoji} [${name}]`
}

export function resolveStickerSelection(args: Record<string, unknown>) {
  const { sticker_id: id, sticker_format: format } = args
  if (id === undefined && format === undefined) return undefined
  if (typeof id !== 'string' || (format !== 'image' && format !== 'marker')) throw new Error('message_send: choose a sticker_id from sticker_catalog and an explicit sticker_format (image or marker)')
  if (['file_path', 'file_name', 'mime_type', 'file', 'files', 'stamp', 'folder', 'temporary', 'read_only'].some(key => args[key] !== undefined)) {
    throw new Error('message_send: sticker_id can’t be combined with file, files, file_path, folder or other file options')
  }
  const sticker = BUILT_IN_EXPRESSIONS.find(entry => entry.catalogId === id)
  if (!sticker) throw new Error('message_send: unknown or stale sticker_id; refresh sticker_catalog')
  return { sticker, format: format as StickerFormat }
}


/** A visible message—not a private gallery item, file ID, URL, or path. Authority lives in the same-room SQL RPC. */
export function resolveStickerReuse(args: Record<string, unknown>): string | undefined {
  const id = args.reuse_sticker_from
  if (id === undefined) return undefined
  if (typeof id !== 'string' || !id.trim()) throw new Error('message_send: reuse_sticker_from must name one message from this chat')
  if (args.whisper === true || ['sticker_id', 'sticker_format', 'reply_to_message_id', 'file', 'files', 'file_path', 'file_name', 'mime_type', 'folder', 'temporary', 'read_only', 'stamp'].some(key => args[key] !== undefined)) {
    throw new Error('message_send: reuse_sticker_from is a main-timeline reply to that public image; omit other sticker, file, reply, or whisper options')
  }
  return id
}

export function assertStickerReuseGroup(kind: unknown, reuse: string | undefined): void {
  if (reuse !== undefined && kind !== 'group') throw new Error('message_send: sticker reuse is available only in the same ordinary group, not a DM or topic. Nothing was sent.')
}

export const STICKER_REUSE_DESCRIPTION = 'Reuse one already-public image in the same ordinary group, replying to its msg: ID. The server checks the audience and reuses the existing file. No DM, private gallery, other room, topic, thread, or whisper.'
