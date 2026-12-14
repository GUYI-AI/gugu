import { listAgents } from '@gugu/core'
import { normalizeAgentType } from '@gugu/core/agentTypes'
import { listAgentNameSerialsViaSupabase } from '@gugu/core/cloud/agentIdentityReconcile'
import { agentsForOwner } from '@gugu/core/local/state/agentOwner'
import { agentNameSerial, nextAgentDefaultName } from '@gugu/core/shared/agentDefaultName'
import { getAgentTypeLabel } from '@gugu/core/shared/enums/agentTypeModels'
import { createLogger } from '../lib/logger'

/**
 * #6396 本机起号的起点:这个账号每个名字前缀在服务端已经用到几号(identity.agent_name_serials,
 * 删掉/改过名的 agent 用过的号也算)。序号只增不减,所以这份也只增不减地合并三路事实:登录时取一次、
 * 窗口告诉主进程「我的 agent 变了」时再取一次(@@@owned-agents-changed)、本机刚发出去的号(落后见 @@@serial-floor-lag)。
 *
 * ⚠️ 它落后了也不会发出重号 —— 服务端按自己的记录把偏低的候选往上抬(identity.provision_taskpage_agent)。
 *    这份的价值是让会话**起来时**的名字就是最终的名字,不在起来一秒后被改名。❌ 所以也不该为它挡启动链。
 */
const serialFloorsByOwner = new Map<string, Map<string, number>>()

function raiseSerialFloor(ownerUserId: string, base: string, serial: number): void {
  const floors = serialFloorsByOwner.get(ownerUserId) ?? new Map<string, number>()
  if ((floors.get(base) ?? 0) < serial) floors.set(base, serial)
  serialFloorsByOwner.set(ownerUserId, floors)
}

function serialFloor(ownerUserId: string, label: string): number {
  return serialFloorsByOwner.get(ownerUserId)?.get(label) ?? 0
}

/** 本机发出去 / 服务端定下的名字若是「<label> <n>」,n 就是用过的号。 */
export function noteAgentName(ownerUserId: string, name: string, label: string): void {
  const serial = agentNameSerial(name, label)
  if (serial !== null) raiseSerialFloor(ownerUserId, label, serial)
}

/**
 * The engine default name a new task is created with (`<label> <n>`): numbered past the owner's
 * roster names and the account's serial floor, and reserved so the next task gets the next number.
 */
export async function defaultTaskAgentName(
  providerId: string,
  taken: readonly string[],
  ownerUserId: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const label = getAgentTypeLabel(normalizeAgentType(providerId))
  const roster = await listAgents(env, { includeGuests: true })
  const owned = ownerUserId ? agentsForOwner(roster, ownerUserId) : roster
  const name = nextAgentDefaultName(owned.map((a) => ({ display_name: a.name })), label, {
    reservedNames: taken,
    floor: ownerUserId ? serialFloor(ownerUserId, label) : 0,
  })
  if (ownerUserId) noteAgentName(ownerUserId, name, label)
  return name
}

const listAgentNameSerialsDefault = (auth: { accessToken: string; userId: string }): Promise<Map<string, number>> =>
  listAgentNameSerialsViaSupabase({ accessToken: auth.accessToken })

/**
 * 同一账号同一时刻只许一发在途。推送是成批来的(批量删 10 个 agent = 10 条 agent_changed),在途时再来的
 * 只记一笔「完了再取一次」—— 那一次取到的是这一批之后的状态,❌ 不是每条推送各打一发。
 */
const floorRefreshByOwner = new Map<string, { again: boolean }>()

function refreshSerialFloors(
  auth: { accessToken: string; userId: string },
  lister: (auth: { accessToken: string; userId: string }) => Promise<Map<string, number>> = listAgentNameSerialsDefault,
): void {
  const inFlight = floorRefreshByOwner.get(auth.userId)
  if (inFlight) {
    inFlight.again = true
    return
  }
  const slot = { again: false }
  floorRefreshByOwner.set(auth.userId, slot)
  void lister(auth)
    .then((serials) => {
      for (const [base, highWater] of serials) raiseSerialFloor(auth.userId, base, highWater)
    })
    .catch((error: unknown) => {
      createLogger('sessionpage/provision').warn(
        { error: error instanceof Error ? error.message : String(error) },
        '#6396 agent_name_serials read failed — the next session numbers from local names; the server lifts a stale candidate',
      )
    })
    .finally(() => {
      if (floorRefreshByOwner.get(auth.userId) === slot) floorRefreshByOwner.delete(auth.userId)
      if (slot.again) refreshSerialFloors(auth, lister)
    })
}

/**
 * 起名要用的账号级事实:各前缀用到几号(#6396)。登录完成后取一次;窗口的账号日志说我已有的 agent 改了名 / 删了、
 * 或整读了我的列表时再取一次(主进程自己不订频道,见 @@@owned-agents-changed)。起名时不现读。
 * @@@serial-floor-lag — 另一台设备刚**建**的 agent,事件到时窗口还认不出是我的:「我的智能体」读过时按 id 读回、
 * 认出是我的再告诉主进程;没读过就不读它,那个号本机的底数要到下次整读列表或登录才跟上。这期间本机起了同号的会话,
 * 服务端把名字提上去,约 1 s 后这条会话被改名 —— 已知、owner 接受过的行为。
 * **不在启动链上**:失败只是让下一条会话照旧自己去取,❌ 不该把登录或建会话拖住。
 */
export function refreshAgentNamingFacts(auth: { accessToken: string; userId: string }): void {
  refreshSerialFloors(auth)
}
