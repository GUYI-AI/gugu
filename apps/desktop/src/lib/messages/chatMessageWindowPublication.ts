import type { MessageItem } from '@gugu/core/shared/types/chat'
import { readPeopleInto } from '../account/readPeopleInto'
import { isOwnedAgent } from '../agents/ownedAgentConversation'
import { imSelectors, type AccountImRepository } from '../imRepository'
import { installIdentityDirectoryBridge, publishIdentityDirectory, publishProfileDirectory, type IdentityDirectorySnapshot, type ProfileDirectorySnapshot } from '../identityDirectoryBridge'
import { rendererLogger } from '../log'
import { messageReferencedUserIds } from './messageReferencedUserIds'

const log = rendererLogger('chat/message-window')
const directoryLog = rendererLogger('chat/identity-directory')

// #6306 会话页投递卡读本地身份缓存的窗口:本模块只由咕咕壳 bundle 引入(store/chat.tsx),加载即装桥 ——
// 早于会话页 bundle 执行,会话页首次订阅就挂得住。契约见 identityDirectoryBridge.ts。
installIdentityDirectoryBridge()

/**
 * 问过 identity 表、这一次没有这一行的发送者 id,按账号(repository)记、带过期:窗口每次追加消息都会重落,
 * 不该每次都为同一个注销账号再发一次读;但「没读到」也可能是刚建的行短暂读不到,
 * 所以只是缓一段时间,不是永久拉黑。
 */
const ABSENT_RETRY_MS = 5 * 60_000
const absentUntil = new WeakMap<AccountImRepository, Map<string, number>>()
/** 正在读的 id:同一个 id 在第一次读回来之前不再发第二次(投递卡每次重读都会来问)。 */
const inFlight = new WeakMap<AccountImRepository, Set<string>>()

/**
 * @@@departed-person — nobody tells me when somebody who sits in no room of mine (they left, or it is an archived agent
 * of mine) changes name or picture or is removed, and their old messages still show them. So an opening of a
 * conversation reads those its messages name, held or not, in the one read that fills in who is missing. A room's seats
 * are its stored roster; a direct conversation has none, its other seat is its row's peer. `read` is who
 * this opening has read: a page further back reads only the people new to it, the next opening reads again. A removed
 * person changes no more. `null`: the conversation is not open, only who is missing is read.
 *
 * 窗口里**还没有身份**的发送者(含被回复者、@ 的收件人)补齐身份。消息行本身由消息存储持有(messageIngest),这里只补身份。
 *
 * 会话列表投影只为**当前成员**索要身份;退群 / 被移出的成员没有成员行,投影闭包再不会为他索要 ——
 * 于是在任何没提交过他身份的设备上,他的历史消息永远空名字、资料卡点不开(#5610 §2.3)。
 * 消息窗口是这些 id 的唯一引用方,所以由它补齐身份。我自己的 agent 连资料一起补:已归档的不在联系人读取里,
 * 名单又只带身份,没有资料就不知道它住在哪台机器(头像上的手机标记)。身份读失败以错误结束(调用方已记日志)。
 */
export async function completeWindowIdentities(repository: AccountImRepository, chatId: string, messages: readonly MessageItem[], read: Set<string> | null): Promise<void> {
  const snapshot = repository.snapshot(), named = messageReferencedUserIds(messages)
  const seated = new Set([repository.accountId, ...snapshot.roster.flatMap((row) => 'seats' in row.value ? row.value.seats.map((seat) => seat.user_id) : []), ...snapshot.chat.map((row) => row.value.peer_user_id)])
  const identities = imSelectors.identitiesById(snapshot), profiles = imSelectors.profilesById(snapshot)
  const departed = new Set(read ? named.filter((id) => !read.has(id) && !seated.has(id) && !identities[id]?.removed_at) : [])
  const held = (id: string) => !!identities[id] && (!!profiles[id] || !isOwnedAgent(identities[id], repository.accountId)) && !departed.has(id)
  for (const id of departed) read?.add(id)
  try {
    await ensureIdentities(repository, held, named, { chatId })
  } catch (error) {
    for (const id of departed) read?.delete(id) // not read after all: the next landing asks again
    throw error
  }
}

/**
 * 把「还没有」(`held` 说了算)的 id 读进本地库 —— 本地身份缓存(IM repository)唯一的按需补取口。消息窗口与会话页投递卡
 * (经 identityDirectoryBridge,#6306)共用它,于是共用同一张「问过、库里没有」的缓期表,不会为同一个 id 各读各的。
 */
async function ensureIdentities(
  repository: AccountImRepository,
  held: (id: string) => boolean,
  ids: readonly string[],
  context: Record<string, unknown>,
): Promise<void> {
  let absent = absentUntil.get(repository)
  if (!absent) absentUntil.set(repository, absent = new Map())
  let reading = inFlight.get(repository)
  if (!reading) inFlight.set(repository, reading = new Set())
  const now = Date.now()
  const wanted = new Set<string>()
  for (const id of ids) {
    if (!held(id) && !reading.has(id) && (absent.get(id) ?? 0) <= now) wanted.add(id)
  }
  if (wanted.size === 0) return
  const asked = [...wanted]
  for (const id of asked) reading.add(id)
  try {
    const identities = await readPeopleInto(repository, asked)
    for (const identity of identities) wanted.delete(identity.id)
    for (const id of wanted) {
      absent.set(id, now + ABSENT_RETRY_MS)
      log.error({ ...context, userId: id }, '[resolve-fail #1624] message sender has no identity row')
    }
  } finally {
    for (const id of asked) reading.delete(id)
  }
}

/**
 * 本地身份缓存的订阅(#6306):聊天页的 state 与会话页的身份目录读的是同一份 identitiesById,缺的 id 交回 ensureIdentities。
 * 会话页要的是两格:只随名单来过身份、没读过资料的人也算缺(@@@profile-cell)。
 */
export function subscribeIdentities(
  repository: AccountImRepository,
  onIdentities: (identities: IdentityDirectorySnapshot) => void,
  onProfiles: (profiles: ProfileDirectorySnapshot) => void,
): () => void {
  const identities = repository.subscribe(imSelectors.identitiesById, (identities) => {
    onIdentities(identities)
    publishIdentityDirectory(identities, (ids) => {
      void ensureIdentities(repository, (id) => imSelectors.profilesById(repository.snapshot())[id]?.openable !== undefined, ids, { source: 'session-page delivery card' })
        .catch((error) => directoryLog.error({ error, ids }, 'ensure identities for session page failed'))
    })
  })
  const profiles = repository.subscribe(imSelectors.profilesById, (profiles) => {
    onProfiles(profiles)
    publishProfileDirectory(profiles)
  })
  return () => { identities(); profiles() }
}

/** 账号作用域结束:关本地库,会话页的身份目录随之清空(目录的寿命 = 这份缓存的寿命)。 */
export function closeImRepository(repository: AccountImRepository): void {
  repository.close()
  publishIdentityDirectory(null, null)
  publishProfileDirectory(null)
}
