import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from './ownSettings'
import type { Reading } from './replica'

/**
 * 群引导(定稿「群引导-一页看懂」,开发管理 12-05):两段,都画成功能栏导览的卡片(TourBubble)。
 * - 建群三步:+ 菜单的「新建群聊」→ 起群名 → 拉人进群。只有「结束引导」:点真按钮才往下走,走到哪一步由界面上开着什么决定。
 *   每个账号只自动出一次,不挂别的条件(❌ 看有没有群、是不是群主:删了群就又弹「先建一个群」,开发管理 12-06)。
 *   示例群还在列表里等着时先不出:示例就是这个人的第一个群(sampleProject),遮罩会盖住它那一行。
 * - 进群四步:建智能体 → @ 智能体派活 → 一件事一个话题 → 点群名进详情。第一次有群在屏幕上时出,自己建的、被拉进去的都算。
 * 两段都不和功能栏导览同时出:首次引导(含功能栏导览)走完或跳过以后才轮到这里。
 */
export const GROUP_BUILD_STEPS = ['menu', 'name', 'members'] as const
export type GroupBuildStep = (typeof GROUP_BUILD_STEPS)[number]
export const GROUP_INSIDE_STEPS = ['agent', 'mention', 'topic', 'details'] as const
export type GroupInsideStep = (typeof GROUP_INSIDE_STEPS)[number]

/**
 * 记在账号上的只有两件人做过的事:
 * - buildEnded:建群那段出过一次(出来那一刻就记,点「结束引导」也记),之后只从「帮助与导览 → 群导览」重看。
 * - insideSeen:进群那段出过一次(中途关掉也算),之后只从「帮助与导览 → 群导览」重看。
 */
export type GroupTourState = { buildEnded: boolean; insideSeen: boolean }
const KEY = 'groupTour'
const NONE: GroupTourState = { buildEnded: false, insideSeen: false }

/** 没有 = 都没做过。格式坏了 throw:❌ 悄悄当成没看过、再弹一遍。 */
function parseGroupTourState(config: Record<string, unknown>): GroupTourState {
  const value = config[KEY]
  if (value === undefined) return NONE
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid group tour progress')
  const { version, buildEnded, insideSeen } = value as Record<string, unknown>
  if (version !== 1 || typeof buildEnded !== 'boolean' || typeof insideSeen !== 'boolean') throw new Error('Invalid group tour progress')
  return { buildEnded, insideSeen }
}

export function useGroupTourState(userId: string | null): Reading<GroupTourState> {
  return useOwnUserSetting(userId, parseGroupTourState)
}

/** 先在本地跟上(下一帧就不再弹),再存到账号上;存的失败交给调用方说。 */
export async function saveGroupTourState(userId: string, change: Partial<GroupTourState>): Promise<void> {
  const merge = (value: unknown) => {
    let current = NONE
    try { current = parseGroupTourState({ [KEY]: value }) } catch { /* 坏的那一份由这次写入盖掉 */ }
    return { version: 1, ...current, ...change }
  }
  if (ownSettings.key('user')) ownSettings.set(['user'], (config) => (config ? { ...config, [KEY]: merge(config[KEY]) } : config))
  await updateOwnSettingsKey(userId, 'user', KEY, merge)
}
