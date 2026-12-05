export interface SessionpageMessageHost {
  /** gugu-dev#181 我发出的一张卡(content_type='card',agentCardModels):不点名、不叫醒人。「已安排」那张由这里落。 */
  sendCardToChat(chatId: string, content: string): Promise<void>;
}
