/** Only host-read messages qualify. Image metadata and tool arguments are never owner approval. */
export type StickerRequestMessage = {
  id: string; chat_id: string; sender_user_id: string; content: string; seq: number
  is_whisper?: boolean; retracted_at?: string | null; unreadable?: boolean
  reply_to_message_id?: string | null
}
export type StickerWriteAction = 'save' | 'update' | 'delete' | 'restore'
const verbs = {
  save: /^(?:(?:请|帮我|请帮我)?(?:收藏|保存|存下)(?:这张|这个|该)(?:图片|表情|图)?(?:到(?:我的)?(?:收藏|表情)(?:里|库)?)?[。！!]?|(?:please )?(?:save|favorite|favourite) (?:this|that) (?:image|picture|sticker)(?: to my (?:stickers|favorites))?[.!]?)$/iu,
  update: /^(?:(?:请|帮我|请帮我)?(?:把.{1,100}?(?:改名|重命名|标签|描述)|改名|重命名|修改|更改|整理|给.{1,100}?加标签)|(?:please )?(?:rename|tag|update|edit|change|organize|organise)\b)/iu,
  delete: /^(?:(?:请|帮我|请帮我)?(?:删除|删掉|移除)|(?:please )?(?:delete|remove)\b)/iu,
  restore: /^(?:(?:请|帮我|请帮我)?(?:恢复|撤销|还原)|(?:please )?(?:restore|undo|recover)\b)/iu,
}
const visible = (message: StickerRequestMessage) => message.id && message.chat_id && message.seq > 0 &&
  message.is_whisper === false && !message.retracted_at && !message.unreadable

export function assertStickerOwnerRequest(request: StickerRequestMessage | null, owner: string,
  action: StickerWriteAction, source?: StickerRequestMessage | null) {
  if (!request || !owner || !visible(request) || request.sender_user_id !== owner) {
    throw new Error('A readable, explicit request from the signed-in owner is required')
  }
  // Fail closed for negated, quoted or merely conversational text. The tool description still requires explicit intent.
  const words = request.content.trim()
  if (!words || words.length > 2000 || /(?:不要|别|不用|无需|不许|不能|不想|吗|么|如何|怎样|[?？]|why\b|whether\b|not\b|never\b|don[’']t\b|["“”「」`])/iu.test(words) || !verbs[action].test(words)) {
    throw new Error('This owner message does not explicitly request the sticker change')
  }
  if (action === 'save') {
    if (!source || !visible(source) || source.chat_id !== request.chat_id ||
        (request.id !== source.id && request.reply_to_message_id !== source.id && !words.includes(source.id))) {
      throw new Error('Reply to the visible source image with the owner’s explicit save request')
    }
  }
}
