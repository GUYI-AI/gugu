// 额度窗口面:取数 + 画条要的几何。窗口本身怎么推导(上限、余量、时长)在
// @gugu/core/billing —— 这里不重算,只把领域结果加上进度条需要的比例。
import { quotaSpendWindows, type QuotaWindows, type SpendWindow } from '@gugu/core/billing'
import { creditRatio } from './creditGeometry'

export type { QuotaWindows }

/**
 * 一个窗口在 UI 上要显示的全部内容:领域量(已用/预留/上限/余量/时长/恢复时刻)之外,
 * 多两条只有进度条才用得上的比例。比例在这里而不在 core —— 「不超过轨道长度」是画条的规矩,
 * 不是额度的规矩。
 */
interface QuotaWindowView extends SpendWindow {
  /** 0..1,已用占比;已用+预留超出上限时截到 1。 */
  usedRatio: number
  heldRatio: number
}

function withBarGeometry(window: SpendWindow): QuotaWindowView {
  const span = window.limit
  const usedRatio = creditRatio(window.used, span)
  const heldRatio = Math.min(1 - usedRatio, creditRatio(window.held, span))
  return { ...window, usedRatio, heldRatio }
}

/** 把服务端窗口变成 UI 直接能画的一条,窗口长度和上限都来自返回值。 */
export function quotaWindowViews(w: QuotaWindows): { period: QuotaWindowView } {
  const { period } = quotaSpendWindows(w)
  return { period: withBarGeometry(period) }
}
