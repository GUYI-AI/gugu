import { rpcData, type GroupAdminRpcClient } from './groupAdmin'

// gugu-dev#2745 机器人:别处运行的智能体拿一个密钥按 Telegram Bot API 接进来。它是创建者账号的,可以加进多个群。
// 谁能做什么由数据库判:资料、密钥、来自哪里、停用、删除只有创建者;加进群照加自己智能体的规则;收到什么由各群的群主和管理员改。
// 读:chat.group_bots 给群里的人看本群的机器人(不在群里的人直接报错);identity.my_bots_v2 是自己建的,连同所在的群。

export const GROUP_BOT_NAME_MAX = 64
export const GROUP_BOT_ORIGIN_MAX = 20

export type GroupBot = {
  id: string
  name: string
  avatar: string | null
  bio: string | null
  guguNumber: number | null
  ownerUserId: string | null
  /** Still a member of the group (a removed bot is listed unseated: it can only come back there). */
  seated: boolean
  listenMode: 'active' | 'passive' | null
  lastPolledAt: string | null
  origin: string | null
  disabled: boolean
  /** Waiting in the approval queue of a group whose managers approve agents (unseated until approved). */
  pending: boolean
}

/** A group one of my bots is in, or waits to be let into (`pending`: no listen mode yet). */
export type BotGroup = { chatId: string; listenMode: 'active' | 'passive' | null; pending: boolean }

export type MyBot = {
  id: string
  name: string
  avatar: string | null
  bio: string | null
  guguNumber: number | null
  lastPolledAt: string | null
  origin: string | null
  disabled: boolean
  /** Oldest first. */
  groups: BotGroup[]
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

export function groupBotFromRow(raw: unknown): GroupBot {
  const row = (raw ?? {}) as Record<string, unknown>
  const id = text(row.agent_user_id), name = text(row.display_name)
  if (!id || !name || typeof row.seated !== 'boolean' || typeof row.disabled !== 'boolean' || typeof row.pending !== 'boolean') {
    throw new Error('group bot: database returned an incomplete row')
  }
  const listen = row.listen_mode
  return {
    id, name,
    avatar: text(row.avatar),
    bio: text(row.bio),
    guguNumber: typeof row.gugu_number === 'number' ? row.gugu_number : null,
    ownerUserId: text(row.owner_user_id),
    seated: row.seated,
    listenMode: listen === 'active' || listen === 'passive' ? listen : null,
    lastPolledAt: text(row.last_polled_at),
    origin: text(row.origin),
    disabled: row.disabled,
    pending: row.pending,
  }
}

function botGroupFromRow(raw: unknown): BotGroup {
  const row = (raw ?? {}) as Record<string, unknown>
  const chatId = text(row.chat_id), listen = row.listen_mode
  if (!chatId || typeof row.pending !== 'boolean') throw new Error('my bots: database returned an incomplete group')
  return { chatId, listenMode: listen === 'active' || listen === 'passive' ? listen : null, pending: row.pending }
}

function myBotFromRow(raw: unknown): MyBot {
  const row = (raw ?? {}) as Record<string, unknown>
  const id = text(row.agent_user_id), name = text(row.display_name)
  if (!id || !name || typeof row.disabled !== 'boolean' || !Array.isArray(row.groups)) {
    throw new Error('my bots: database returned an incomplete row')
  }
  return {
    id, name,
    avatar: text(row.avatar),
    bio: text(row.bio),
    guguNumber: typeof row.gugu_number === 'number' ? row.gugu_number : null,
    lastPolledAt: text(row.last_polled_at),
    origin: text(row.origin),
    disabled: row.disabled,
    groups: row.groups.map(botGroupFromRow),
  }
}

/** The Bot API root; a method is `<root>/bot<token>/<method>`, a file `<root>/file/bot<token>/<file_path>`. */
export function botApiRoot(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/bot-api`
}

/** chat: the client on the chat schema; identity: on the identity schema. The caller is the signed-in person. */
export function createGroupBots(chat: GroupAdminRpcClient, identity: GroupAdminRpcClient) {
  // Every call names its function and arguments literally: the release contract gate reads `.rpc('name', { keys })`.
  const list = (name: string, data: unknown): unknown[] => {
    if (!Array.isArray(data)) throw new Error(`${name}: database returned no list`)
    return data
  }

  // The one row a create answers: the new bot and its token.
  const made = (name: string, data: unknown): { id: string; token: string } => {
    const rows = list(name, data)
    const row = (rows[0] ?? {}) as Record<string, unknown>
    const id = text(row.agent_user_id), token = text(row.token)
    if (rows.length !== 1 || !id || !token) throw new Error(`${name}: database returned no bot`)
    return { id, token }
  }

  return {
    async list(chatId: string): Promise<GroupBot[]> {
      return list('group_bots', await rpcData(chat.rpc('group_bots', { p_chat_id: chatId }))).map(groupBotFromRow)
    },
    async mine(): Promise<MyBot[]> {
      return list('my_bots_v2', await rpcData(identity.rpc('my_bots_v2', {}))).map(myBotFromRow)
    },
    /** The token comes back once, here; the database keeps only its hash. */
    async create(chatId: string, name: string, origin: string | null, confirmed = false): Promise<{ id: string; token: string }> {
      return made('create_group_bot_v2', await rpcData(identity.rpc('create_group_bot_v2', { p_chat_id: chatId, p_display_name: name, p_origin: origin, p_confirmed: confirmed })))
    },
    /** A bot in no group yet; its creator adds it to groups as any agent of theirs. */
    async createOwn(name: string, origin: string | null): Promise<{ id: string; token: string }> {
      return made('create_bot', await rpcData(identity.rpc('create_bot', { p_display_name: name, p_origin: origin })))
    },
    async rotate(botId: string): Promise<string> {
      const token = text(await rpcData(identity.rpc('rotate_bot_token', { p_agent_user_id: botId })))
      if (!token) throw new Error('rotate_bot_token: database returned no token')
      return token
    },
    setOrigin: async (botId: string, origin: string | null) => { await rpcData(identity.rpc('set_bot_origin', { p_agent_user_id: botId, p_origin: origin })) },
    setDisabled: async (botId: string, disabled: boolean) => { await rpcData(identity.rpc('set_bot_disabled', { p_agent_user_id: botId, p_disabled: disabled })) },
  }
}
