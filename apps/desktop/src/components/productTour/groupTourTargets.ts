import { GROUP_BUILD_STEPS, type GroupBuildStep, type GroupInsideStep } from '../../lib/groupTour'
import type { TourStepId } from '@/lib/productTour'
import type { TourLaunch, TourResult } from '@/lib/productTourTask'
import { SIDEBAR, visible, type Target } from './tourTargets'

/** 建群那一步的目标,连同点击能落到的那张弹窗(Spotlight `reach`)。 */
export type GroupBuildTarget = Target & { step: GroupBuildStep; reach: HTMLElement | null }

const SHEET = '[data-testid="create-group-modal"]'

/**
 * 建群三步走到哪由界面上开着什么决定(❌ 自己记一个步数,和界面对不上):选人那一页开着 = 第 3 步,指着「创建群聊」;
 * 起群名那一页开着 = 第 2 步,高亮整张弹窗,气泡仍指向群名框和「下一步」;都没开 = 第 1 步,+ 菜单开着指「新建群聊」,没开指「+」。弹窗关掉(取消)就回到第 1 步。
 */
export function findGroupBuildTarget(): GroupBuildTarget | null {
  const sheet = document.querySelector<HTMLElement>(SHEET)
  const reach = visible(sheet) ? sheet : null
  const create = reach?.querySelector('[data-picker-confirm]') ?? null
  if (reach && visible(create)) return { step: 'members', element: create, reach }
  const name = reach?.querySelector('[data-testid="create-group-name"]') ?? null
  const next = reach?.querySelector('[data-testid="create-group-next"]') ?? null
  if (reach && visible(name) && visible(next)) {
    return { step: 'name', element: name, reach, getRect: () => {
      const field = name.getBoundingClientRect()
      const button = next.getBoundingClientRect()
      const left = Math.min(field.left, button.left)
      const top = Math.min(field.top, button.top)
      return new DOMRect(left, top, Math.max(field.right, button.right) - left, Math.max(field.bottom, button.bottom) - top)
    } }
  }
  const item = document.querySelector('[data-testid="sidebar-create-create-group"]')
  if (visible(item)) return { step: 'menu', element: item, reach: null }
  const plus = document.querySelector(`${SIDEBAR} [data-testid="sidebar-create-menu"]`)
  return visible(plus) ? { step: 'menu', element: plus, reach: null } : null
}

const INSIDE: Record<GroupInsideStep, string> = {
  // 群名下面那一行的「创建智能体」(内层侧栏的头)。
  agent: '[data-inner-head-create]',
  task: '[data-testid="group-agent-creation-composer"]',
  mention: '[data-chat-composer-host]',
  // 消息下面的话题行;新群里还没有就跳过这一步(规范 2.3)。指最近的那一条。
  topic: '[data-testid="topic-anchor-row"]',
  // 顶部中间的群名。
  details: '[data-testid="conversation-capsule"]',
}

export function findGroupInsideTarget(step: GroupInsideStep, chatId?: string): Target | null {
  if (step === 'agent' && chatId) {
    const element = document.querySelector(`[data-inner-sidebar-chat="${CSS.escape(chatId)}"] ${INSIDE.agent}`)
    return visible(element) ? { element } : null
  }
  if (step === 'task' && chatId) {
    const element = document.querySelector(`[data-agent-creation-layer="${CSS.escape(chatId)}"] ${INSIDE.task}`)
    return visible(element) ? { element } : null
  }
  if (chatId && (step === 'mention' || step === 'topic')) {
    const scope = document.querySelector(`[data-chat-slot="${CSS.escape(chatId)}"]`)
    const shown = [...(scope?.querySelectorAll(INSIDE[step]) ?? [])].filter(visible)
    const element = step === 'topic' ? shown.at(-1) : shown[0]
    return element ? { element } : null
  }
  if (step === 'details') {
    const details = document.querySelector('[data-testid="conversation-card-details"]')
    if (visible(details)) return { element: details }
  }
  const shown = [...document.querySelectorAll(INSIDE[step])].filter(visible)
  const element = step === 'topic' ? shown.at(-1) : shown[0]
  return element ? { element } : null
}

/** A hidden/unmounted conversation cannot tell us its current topic targets. */
export function groupTourTopicAvailability(chatId: string | undefined, freshGroup: boolean): boolean | undefined {
  if (freshGroup) return false
  if (!chatId || !findGroupInsideTarget('mention', chatId)) return
  return Boolean(findGroupInsideTarget('topic', chatId))
}

/** The same route drives the saved position in Help and the bubble's current/total. */
export function productTourRoute(steps: readonly TourStepId[], topicAvailable?: boolean, insideOnly = false): TourStepId[] {
  return steps.filter((step) => !(topicAvailable === false && step === 'topic') && !(insideOnly && GROUP_BUILD_STEPS.includes(step as never)))
}

export function findGroupResultTarget(chatId: string, launch: TourLaunch, result?: TourResult): Target | null {
  const element = result
    ? document.querySelector(`[data-chat-slot="${CSS.escape(chatId)}"] [data-msg-id="${CSS.escape(result.replyId ?? launch.cardId)}"] ${result.replyId ? '[data-message-bubble]' : '[data-testid="composer-card"]'}`)
    : document.querySelector(`[data-inner-sidebar-chat="${CSS.escape(chatId)}"] [data-inner-sidebar-section="agents"] [data-session-id="${CSS.escape(launch.sessionId)}"]`)
  return visible(element) ? { element } : null
}
