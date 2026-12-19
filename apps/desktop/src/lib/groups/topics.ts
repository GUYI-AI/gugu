import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { currentGroupAdmin } from '../groupAdmin'
// 话题(topic)的服务层 —— product spec。
//
// 话题本身就是一条 chat(kind='topic'),所以**发消息、读历史、已读水位、成员管理一律复用现有
// chatService 那套**,这个文件只承担话题特有的三件事:从一条消息开出来、列出一条线上的话题、
// 以及「群里 agent 超过 5 个自动转 passive」那条系统消息背后的撤回台账。
//
// ❌ 不在这里做的事:
//   · 可见性判断 —— 归 RLS(chat.can_see_topic),客户端再判一遍就是第二个属主。
//   · 参与者维护 —— 归数据库触发器(说话/被 @ 当场入列),客户端 ❌ 不许直写 chat_members。
//   · 沉降 —— 纯列表位置,由 last_message_at 派生,不落任何状态位。
import type { TopicSummary } from '@gugu/core/shared/types/chat'
import { chatDb, getCurrentAuthUserId } from '../supabase'
import { decimal } from '../sync/wire'
import { i18n } from '@/i18n/runtime'

export type CreateTopicInput = {
  topicId?: string
  sourceChatId: string
  /** 话题讲的那条消息;不讲某一条消息就不给,服务端把它自己那行开话题提示记作来源。 */
  sourceMessageId?: string | null
  /** 不给就由服务端截自来源消息首行前 40 字(spec:名字没人会认真起,不值得为它多一次等待)。 */
  name?: string | null
  /** 开的时候顺手带进来的人/agent。只收来源线里已有的成员,服务端过滤。 */
  memberUserIds?: string[]
}

export type CreatedTopic = {
  chat_id: string
  public_id: number | null
  name: string
  source_chat_id: string
  source_message_id: string
  creator_user_id: string | null
}

type RawCreatedTopic = Partial<Record<keyof CreatedTopic, unknown>>
type RawTopicSummary = Partial<Record<keyof TopicSummary, unknown>>

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

/** 自动调档台账的一条:界面在它挂着的那条系统消息上画「全部撤回」。 */
type AgentFloodAdjustment = {
  id: string
  chat_id: string
  message_id: string
  agent_count: number
  changed_count: number
  undone_at: string | null
}

export const topicService = {
  /** Archive as the signed-in human; the backend checks source-conversation authority. */
  async archiveTopic(chatId: string): Promise<string> {
    const { data, error }: PostgrestSingleResponse<{ chat_id?: unknown; status?: unknown; list_v?: unknown } | null> = await chatDb.rpc('archive_topic_as', {
      p_chat_id: chatId,
      p_as_user_id: await getCurrentAuthUserId(),
    })
    if (error) throw new Error(error.message)
    if (data?.chat_id !== chatId || data.status !== 'archived') {
      throw new Error('archive_topic_as: database did not confirm topic deletion')
    }
    // My seat's list version after it (@@@list-v): the topic's line is gone as of it.
    return decimal(data as Record<string, unknown>, 'list_v', 'archive_topic_as')
  },

  /**
   * 从一条已有消息开一条话题。一步完成 —— ❌ 没有成员勾选、没有可见性开关、没有确认按钮。
   * 服务端校验来源线存在、我在里面、给了来源就要真属于它且不是系统行,话题上不许再开话题。
   */
  async createTopic(input: CreateTopicInput): Promise<CreatedTopic> {
    const { data, error }: PostgrestSingleResponse<unknown> = await chatDb.rpc('create_topic', {
      ...(input.topicId ? { p_topic_id: input.topicId } : {}),
      p_source_chat_id: input.sourceChatId,
      p_source_message_id: input.sourceMessageId ?? null,
      p_name: input.name?.trim() || null,
      p_member_user_ids: input.memberUserIds?.length ? input.memberUserIds : null,
    })
    if (error) throw new Error(error.message)
    const row = (Array.isArray(data) ? data[0] : data) as RawCreatedTopic | undefined
    const chatId = text(row?.chat_id)
    const sourceMessageId = text(row?.source_message_id)
    // fail loud:RPC 回了空行说明来源校验在服务端就没过,❌ 不许静默返回一个假的空话题。
    if (!row || !chatId || !sourceMessageId) throw new Error('create_topic returned no topic; the source message may have been deleted')
    return {
      chat_id: chatId,
      public_id: typeof row.public_id === 'number' ? row.public_id : null,
      name: text(row.name) ?? i18n.t('topic.untitled', { ns: 'messaging' }),
      source_chat_id: text(row.source_chat_id) ?? input.sourceChatId,
      source_message_id: sourceMessageId,
      creator_user_id: text(row.creator_user_id),
    }
  },

  /**
   * 一条线上长出来的全部话题。锚点卡与话题清单共用这一个数据源。
   * 可见继承来源 ⇒ 只要我在来源线里就列得出;是不是参与者由 is_participant 说清,两件事不混。
   * 给了 topicChatId 就只读那一条(不在这条线上、已归档或看不见 ⇒ 空)。
   */
  async listTopicsOfChat(sourceChatId: string, topicChatId?: string): Promise<TopicSummary[]> {
    const { data, error }: PostgrestSingleResponse<RawTopicSummary[] | null> = await chatDb.rpc('list_topics_of_chat', topicChatId
      ? { p_source_chat_id: sourceChatId, p_topic_chat_id: topicChatId }
      : { p_source_chat_id: sourceChatId })
    if (error) throw new Error(error.message)
    // A topic left out of an answer is gone (@@@watcher-topics): only a real answer may leave one out.
    if (!Array.isArray(data)) throw new Error('list_topics_of_chat answered without rows')
    return data.flatMap(raw => {
      const chatId = text(raw.chat_id)
      const sourceMessageId = text(raw.source_message_id)
      if (!chatId || !sourceMessageId) return []
      return [{
        chat_id: chatId,
        name: text(raw.name) ?? i18n.t('topic.untitled', { ns: 'messaging' }),
        source_message_id: sourceMessageId,
        creator_user_id: text(raw.creator_user_id),
        last_message_at: text(raw.last_message_at),
        message_count: Number(raw.message_count ?? 0),
        participant_count: Number(raw.participant_count ?? 0),
        is_participant: raw.is_participant === true,
      }]
    })
  },

  /** 一条群里目前那条「自动转 passive」系统消息对应的台账(没有就是 null)。 */
  async getAgentFloodAdjustment(messageId: string, signal: AbortSignal): Promise<AgentFloodAdjustment | null> {
    const { data, error } = await chatDb
      .from('agent_flood_adjustments')
      .select('id, chat_id, message_id, agent_count, changed, undone_at')
      .eq('message_id', messageId)
      .limit(1).abortSignal(signal)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return null
    const row = data as Record<string, unknown>
    const id = text(row.id)
    const chatId = text(row.chat_id)
    if (!id || !chatId) return null
    return {
      id,
      chat_id: chatId,
      message_id: messageId,
      agent_count: Number(row.agent_count ?? 0),
      changed_count: Array.isArray(row.changed) ? row.changed.length : 0,
      undone_at: text(row.undone_at),
    }
  },

  /** 一键全撤:把自动转成的 passive 全部还原。撤回不解除「每个群只做一次」的闸门。 */
  async undoAgentFloodAdjustment(adjustmentId: string): Promise<number> {
    const result = await (await currentGroupAdmin()).undoFlood(adjustmentId)
    return result.restored as number
  },
}
