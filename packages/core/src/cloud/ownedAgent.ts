import { resourceLimitMessage } from './resourceLimit'
import { egress } from '../shared/egress'
import type { AgentType } from '../agentTypes'

// @@@owned-agent-rest - provision an agent identity owned by the current human via the identity-schema
export interface ProvisionOwnedAgentInput {
  supabaseUrl: string
  anonKey: string
  accessToken: string
  displayName: string
  /** 可空：没有上传头像时 canonical identity 持久化 null。 */
  avatar: string | null
  agentType: AgentType
  deviceId: string
  localPath?: string | null
  promptPath?: string | null
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}

export interface ProvisionedOwnedAgent {
  id: string
  displayName: string
  avatar: string | null
  createdAt: string | null
}

export async function provisionOwnedAgent(
  input: ProvisionOwnedAgentInput
): Promise<ProvisionedOwnedAgent> {
  const base = input.supabaseUrl.replace(/\/$/, '')
  const doFetch = input.fetchImpl ?? egress.fetch
  const response = await doFetch(`${base}/rest/v1/rpc/create_owned_agent`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      apikey: input.anonKey,
      'Content-Type': 'application/json',
      'Content-Profile': 'identity',
      'Accept-Profile': 'identity',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      p_display_name: input.displayName,
      p_avatar: input.avatar,
      p_agent_type: input.agentType,
      p_device_id: input.deviceId,
      p_local_path: input.localPath ?? null,
      p_prompt_path: input.promptPath ?? null
    })
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(resourceLimitMessage(provisionFailure(detail)) ?? `create_owned_agent failed (${response.status}): ${detail}`)
  }
  const rows = (await response.json()) as
    | Array<{ id: string; display_name: string; avatar: string | null; created_at: string | null }>
    | null
  const row = Array.isArray(rows) ? rows[0] : null
  if (!row) throw new Error('create_owned_agent returned no agent')
  return {
    id: row.id,
    displayName: row.display_name,
    avatar: row.avatar ?? null,
    createdAt: row.created_at ?? null
  }
}

// #5331 会话页会话启动:铸身份 + 名字唯一性 = **一次**往返。
// 老链是查名字面 → 铸身份 → 查群 → 加座位/建群四发串行;owner 机器上每发 0.44 s、冷连接 1.4 s。
// An agent created in a chat is minted and admitted there in that same trip (identity.provision_agent_in_chat): a chat
// that refuses it rolls the mint back, so the agent never exists outside the chat it was created for.
export interface ProvisionSessionpageAgentOneTripInput {
  supabaseUrl: string
  anonKey: string
  accessToken: string
  /** 客户端预生成的身份 id:启动链可以在身份落地前就把它写进引擎启动参数。 */
  agentId: string
  /** 已对本机名册去过重的候选名;云端那一半的去重在服务端做。 */
  displayName: string
  /**
   * serial =「<label> <n>」自增约定:服务端从 max(这个账号该前缀用过的最大号 + 1, n) 起号并原子占号(#6396 只增不减),
   *          再跳过此刻被占的名字;
   * explicit = 保名 —— 起会话方显式给的名字,或本机早已发出去、云端这次才补登记的名字;此刻被占 ⇒ 同样从
   *            这个前缀的账本往上占号(「Claude 29」被占 ⇒ 下一个没用过的 Claude 号;「小弟」被占 ⇒ 小弟 2、3 …)。
   */
  nameMode: 'serial' | 'explicit'
  agentType: AgentType
  deviceId: string
  localPath?: string | null
  /** The chat it is created in (asTask: a task seat); absent = created in no chat. */
  chat?: { chatId: string; asTask: boolean } | null
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}

export interface ProvisionedSessionpageAgentOneTrip {
  agentId: string
  /** 服务端最终定下的名字(云端撞名时会与候选名不同)。 */
  displayName: string
  /** What the chat answered: joined | already_member | pending_approval; null = created in no chat. */
  chatStatus: string | null
}

/** The server answered and decided (4xx that is not a rolled-back transaction): running it again gives the same answer. */
export class ProvisionRefusedError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message)
    this.name = 'ProvisionRefusedError'
  }
}

function provisionFailure(detail: string): { code?: string; message?: string } | null {
  try { return JSON.parse(detail) } catch { return null }
}

/** SQLSTATEs of a transaction the database rolled back because of a concurrent one: worth running again. */
const ROLLED_BACK_CODES = new Set(['40P01', '40001'])

export async function provisionSessionpageAgentOneTrip(
  input: ProvisionSessionpageAgentOneTripInput
): Promise<ProvisionedSessionpageAgentOneTrip> {
  const base = input.supabaseUrl.replace(/\/$/, '')
  const doFetch = input.fetchImpl ?? egress.fetch
  const response = await doFetch(`${base}/rest/v1/rpc/provision_agent_in_chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      apikey: input.anonKey,
      'Content-Type': 'application/json',
      'Content-Profile': 'identity',
      'Accept-Profile': 'identity',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      p_agent_id: input.agentId,
      p_display_name: input.displayName,
      p_name_mode: input.nameMode,
      p_agent_type: input.agentType,
      p_device_id: input.deviceId,
      p_local_path: input.localPath ?? null,
      p_chat_id: input.chat?.chatId ?? null,
      p_as_task: input.chat?.asTask ?? false
    })
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    const body = provisionFailure(detail)
    const message = resourceLimitMessage(body) ?? `provision_agent_in_chat failed (${response.status}): ${body?.message ?? detail}`
    if (response.status >= 400 && response.status < 500 && !(body?.code && ROLLED_BACK_CODES.has(body.code))) {
      throw new ProvisionRefusedError(response.status, body?.code, message)
    }
    throw new Error(message)
  }
  const rows = (await response.json()) as
    | Array<{ agent_id: string; display_name: string; chat_status: string | null }>
    | null
  const row = Array.isArray(rows) ? rows[0] : null
  if (!row?.agent_id) throw new Error('provision_agent_in_chat returned no agent')
  return { agentId: row.agent_id, displayName: row.display_name, chatStatus: row.chat_status ?? null }
}
