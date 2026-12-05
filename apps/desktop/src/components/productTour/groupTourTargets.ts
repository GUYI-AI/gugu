import type { GroupBuildStep, GroupInsideStep } from '../../lib/groupTour'
import { SIDEBAR, visible, type Target } from './tourTargets'

/** 建群那一步的目标,连同点击能落到的那张弹窗(Spotlight `reach`)。 */
export type GroupBuildTarget = Target & { step: GroupBuildStep; reach: HTMLElement | null }

const SHEET = '[data-testid="create-group-modal"]'

/**
 * 建群三步走到哪由界面上开着什么决定(❌ 自己记一个步数,和界面对不上):选人那一页开着 = 第 3 步,指着底部的「跳过」「创建群聊」两个按钮;
 * 起群名那一页开着 = 第 2 步,指着群名框;都没开 = 第 1 步,+ 菜单开着指「新建群聊」,没开指「+」。弹窗关掉(取消)就回到第 1 步。
 */
export function findGroupBuildTarget(): GroupBuildTarget | null {
  const sheet = document.querySelector<HTMLElement>(SHEET)
  const reach = visible(sheet) ? sheet : null
  // Only the two buttons, 跳过 · 创建群聊, 4 outside them (design review 12-05): ❌ the whole footer bar.
  const actions = reach?.querySelector('[data-picker-confirm-actions]') ?? null
  if (reach && visible(actions)) return { step: 'members', element: actions, reach, pad: 4 }
  const name = reach?.querySelector('[data-testid="create-group-name"]') ?? null
  if (reach && visible(name)) return { step: 'name', element: name, reach }
  const item = document.querySelector('[data-testid="sidebar-create-create-group"]')
  if (visible(item)) return { step: 'menu', element: item, reach: null }
  const plus = document.querySelector(`${SIDEBAR} [data-testid="sidebar-create-menu"]`)
  return visible(plus) ? { step: 'menu', element: plus, reach: null } : null
}

const INSIDE: Record<GroupInsideStep, string> = {
  // 群名下面那一行的「创建智能体」(内层侧栏的头)。
  agent: '[data-inner-head-create]',
  mention: '[data-chat-composer-host]',
  // 消息下面的话题行;新群里还没有就跳过这一步(规范 2.3)。指最近的那一条。
  topic: '[data-testid="topic-anchor-row"]',
  // 顶部中间的群名。
  details: '[data-testid="conversation-capsule"]',
}

export function findGroupInsideTarget(step: GroupInsideStep): Target | null {
  const shown = [...document.querySelectorAll(INSIDE[step])].filter(visible)
  const element = step === 'topic' ? shown.at(-1) : shown[0]
  return element ? { element } : null
}
