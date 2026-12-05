/**
 * #1183 — new agents default to "<tool label> <serial>" (e.g. `Codex 1`, `Codex 2`) so creating
 * several same-type agents in a row never produces multiple indistinguishable rows all named "Codex".
 *
 * #6396 — the serial only goes up. It used to be「同类型现存数量 + 1」, which handed a deleted agent's
 * number back out (owner had `Claude 28`, the next session was `Claude 18`). The name is the addressing
 * name, so a reused number makes an old「让 Claude 18 去做」point at a different agent. Now:
 *   - serial = (highest number this account has ever used for this label) + 1;
 *   - "ever used" = max(`floor`, every `<label> <n>` among the names passed in). `floor` is the server's
 *     record (identity.agent_name_serials — it also remembers deleted and renamed agents); the names
 *     cover what the server has not seen yet (a local row whose cloud half has not landed);
 *   - that is larger than every known `<label> <n>`, so it can never equal one (「保证默认不重名」).
 * The server is the authority: identity.provision_taskpage_agent lifts a candidate that is below its
 * record. A correct `floor` just means the name a session starts with is the name it keeps.
 */
import { normalizeAgentType, VALID_AGENT_TYPES } from '../agentTypes'
import { getAgentTypeLabel } from './enums/agentTypeModels'
type OwnedAgentLike = { display_name: string }

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `<label> <n>` → n; anything else → null. Same shape as the server's `^(.*\S)\s+(\d{1,9})$`. */
export function agentNameSerial(name: string, label: string): number | null {
  const match = new RegExp(`^${escapeRegExp(label)}\\s+(\\d{1,9})$`).exec(name.trim())
  return match ? Number(match[1]) : null
}

/** The same engine-default identity name used by automatic naming and Agent cards. */
export function isAgentDefaultName(name: string, agentType: string | null | undefined): boolean {
  return agentNameSerial(name, getAgentTypeLabel(normalizeAgentType(agentType))) !== null
}

/** SQLite 的 `CURRENT_TIMESTAMP` 是不带时区的 UTC(`2026-10-16 19:00:00`);ISO 串照常解析。 */
export function parseCreatedAt(value: string | undefined): number | null {
  if (!value) return null
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value) ? `${value.replace(' ', 'T')}Z` : value
  const at = Date.parse(iso)
  return Number.isFinite(at) ? at : null
}

/** 从开始起名(签票 + 模型)到落名的预算。过了就放弃,名字留在序号名 / harness 起的名上(apps/desktop/electron/session-title-namer.ts)。 */
export const SESSION_TITLE_TIMEOUT_MS = 5_000

/** 从建出会话 / 身份到起名开始(身份供给、云端落地)留的余量。 */
const NAMING_START_MARGIN_MS = 5_000

/**
 * 「正在生成名称…」最多显示这么久:起名器能用的全部时间。到点名字还是序号名 = 起名没成(没开、被拒、超时),
 * 显示退回序号名。只从起名器的预算推出来,❌ 另写一个更长的数:60 s 的旧窗口让一次已经被拒的起名在每台设备上
 * 都空挂一分钟。
 */
export const AGENT_NAMING_WINDOW_MS = NAMING_START_MARGIN_MS + SESSION_TITLE_TIMEOUT_MS

/** A display-only deadline, measured from the identity (or session) creation time. */
export function agentNamingUntil(name: string, agentType: string | null | undefined, createdAt: string | number | undefined, now: number): number | null {
  const created = typeof createdAt === 'number' ? createdAt : parseCreatedAt(createdAt)
  if (created === null) return null
  const until = created + AGENT_NAMING_WINDOW_MS
  if (!Number.isFinite(until) || now >= until) return null
  // No name yet: the agent was just made here and its host has not given it its numbered name — it is being named too.
  const isDefault = name === '' ? true : agentType
    ? isAgentDefaultName(name, agentType)
    : VALID_AGENT_TYPES.some(type => isAgentDefaultName(name, type))
  return isDefault ? until : null
}

export function nextAgentDefaultName(
  ownedAgents: OwnedAgentLike[],
  label: string,
  options: {
    /** Names that are taken but are not the owner's agents list (e.g. the account's cloud agents). */
    reservedNames?: Iterable<string>
    /** Highest number the server has recorded for this label (0 = none yet). */
    floor?: number
  } = {},
): string {
  // 起点比每个已知的「<label> <n>」都大,所以不会与其中任何一个逐字相同 —— 不重名由构造保证,不用再撞名往后跳。
  let highest = options.floor ?? 0
  for (const name of [...ownedAgents.map((a) => a.display_name), ...(options.reservedNames ?? [])]) {
    highest = Math.max(highest, agentNameSerial(name, label) ?? 0)
  }
  return `${label} ${highest + 1}`
}

/**
 * #4007 — 显式给的名字也要唯一。可读名就是寻址名(spec agent-provisioning「命名即寻址名」):一旦出现
 * 两个逐字相同的显示名,「查通讯录把名字解析成 ID」就没有确定答案了 —— 所以派活的一方指定名字这条路
 * 不能绕过唯一性,只能换一种达成方式。
 *
 * 与上面那条自增的 bump 同型,只是起点不同:自增名天生带序号,显式名不带,所以精确重名时从 2 开始追加
 * (`小弟` → `小弟 2`)。❌ 不按 agent_type 分组比对 —— 寻址用的是名字本身,跨类型重名一样解析不出人。
 */
export function uniqueAgentDisplayName(
  ownedAgents: OwnedAgentLike[],
  requested: string,
  reservedNames: Iterable<string> = [],
): string {
  const name = requested.trim()
  if (!name) throw new Error('uniqueAgentDisplayName: requested name is blank')
  const taken = new Set([...ownedAgents.map((a) => a.display_name), ...reservedNames])
  if (!taken.has(name)) return name
  let serial = 2
  while (taken.has(`${name} ${serial}`)) serial += 1
  return `${name} ${serial}`
}
