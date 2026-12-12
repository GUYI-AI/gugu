import { parseAttachmentContent } from './attachmentModels.ts'
import { conversationLink } from './guguLink.ts'
import { REACTIONS } from './reactionCatalog.ts'

type StickerMood = 'work' | 'mood' | 'celebration'

// Search aliases for native Unicode emoji; no bundled sticker images.
const emojiAliases: Readonly<Record<string, readonly string[]>> = {
  '👀': ['watching', 'reading', 'looking', 'eyes', 'in progress', '在看', '关注', '进行中'],
  '👍': ['good', 'approve', 'agree', 'thumbs up', '点赞', '同意', '认可'],
  '🎉': ['party', 'congratulations', 'yay', '耶', '恭喜', '成功'],
  '🤔': ['hmm', 'question', 'pondering', 'consider', '想想', '斟酌', '疑惑'],
  '🙏': ['thank you', 'grateful', 'gratitude', '多谢', '谢谢', '感激'],
  '❤️': ['heart', 'affection', 'appreciation', '喜欢', '爱你', '爱心'],
  '😂': ['funny', 'lol', 'joke', '笑死', '好笑', '哈哈'],
  '🚀': ['ship', 'rocket', 'deploy', 'release', '上线', '发射', '发布'],
  '✅': ["complete", "resolved", "pass", "done", "通过", "完成", "搞定"],
  '⏳': ["wait", "hold", "pending", "稍后", "等待", "等会儿"],
  '👌': ["ok", "confirmed", "acknowledged", "收到", "好的", "明白"],
  '❓': ["question", "unknown", "unclear", "疑问", "确认一下", "不懂"],
  '❌': ["blocked", "incorrect", "declined", "拦住", "不通过", "错误", "失败"],
  '😊': ["nice", "smile", "微笑", "和善", "满意"],
  '😀': ["happy", "delighted", "grin", "开心", "快乐"],
  '😍': ["adore", "lovely", "heart eyes", "好喜欢", "爱了", "心动"],
  '😉': ["wink", "tease", "just kidding", "开玩笑", "眨眼"],
  '😎': ["cool", "sunglasses", "帅", "酷", "真行"],
  '😮': ["surprise", "unexpected", "wow", "震惊", "意外", "惊讶"],
  '😢': ["sad", "sorry", "tears", "难过", "可惜", "抱歉"],
  '😭': ["cry", "sobbing", "pain", "大哭", "破防", "流泪"],
  '🤣': ["rofl", "rolling", "笑翻", "地上打滚", "爆笑"],
  '😅': ["phew", "relief", "awkward", "尴尬", "汗颜", "松一口气"],
  '💯': ["perfect", "hundred", "score", "一百分", "满分", "太棒"],
  '🔥': ["fire", "hot", "trending", "火热", "爆火", "燃"],
  '👏': ["applause", "bravo", "clap", "掌声", "鼓掌", "好样"],
}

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

  return eligible.filter(item => emojiAliases[item.emoji]?.some(alias => normalizeExpressionQuery(alias) === needle))
    .map(item => item.emoji)
}

/** A visible message—not a private gallery item, file ID, URL, or path. Authority lives in the same-room SQL RPC. */
export function resolveStickerReuse(args: Record<string, unknown>): string | undefined {
  const id = args.reuse_sticker_from
  if (id === undefined) return undefined
  if (typeof id !== 'string' || !id.trim()) throw new Error('message_send: reuse_sticker_from must name one message from this chat')
  if (args.whisper === true || ['reply_to_message_id', 'file', 'files', 'file_path', 'file_name', 'mime_type', 'folder', 'temporary', 'read_only', 'stamp'].some(key => args[key] !== undefined)) {
    throw new Error('message_send: reuse_sticker_from is a main-timeline reply to that public image; omit other sticker, file, reply, or whisper options')
  }
  return id
}

export function assertStickerReuseGroup(kind: unknown, reuse: string | undefined): void {
  if (reuse !== undefined && kind !== 'group') throw new Error('message_send: sticker reuse is available only in the same ordinary group, not a DM or topic. Nothing was sent.')
}

export const STICKER_REUSE_DESCRIPTION = 'Reuse one already-public image in the same ordinary group, replying to its msg: ID. The server checks the audience and reuses the existing file. No DM, private gallery, other room, topic, thread, or whisper.'

/** Receipt facts for the same confirmed group message, never inferred from the agent's tool arguments. */
export function confirmedStickerReceipt(row: Readonly<Record<string, unknown>>) {
  if (row.content_type !== 'attachment' || row.is_sticker !== true || typeof row.content !== 'string'
    || typeof row.id !== 'string' || typeof row.chat_id !== 'string' || typeof row.file_item_id !== 'string') return
  const attachment = parseAttachmentContent(row.content, { file_item_id: row.file_item_id })
  if (attachment) return { is_sticker: true as const, file_name: attachment.fileName, size_bytes: attachment.sizeBytes,
    mime_type: attachment.mimeType, source_link: conversationLink(row.chat_id, row.id) }
}
