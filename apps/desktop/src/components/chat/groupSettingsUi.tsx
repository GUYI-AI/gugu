import { useId, type ChangeEvent, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { DUR_FAST_MS, tween } from '@/styles/motion'
import { ChevronLeft, ChevronRight, PhoneChatChevronLeft } from '@/lib/icons'
import { IconButton } from '../ui/IconButton'
import { PhoneOwnServerButton } from '@/pages/login/OwnServer'
import { useBackLayer } from '../ui/sheetStack'
import './phone-details.css'
import { Switch } from '../ui/Switch'
import { NativeSelect } from '../settings/SettingsSelect'
import { useMobileShell } from '@/hooks/useMobileShell'
import {
  settingsRowStyle,
  settingsCenteredRowStyle,
  settingsRowLabelStyle,
  settingsRowSubtitleStyle,
} from './groupSettingsStyles'

// @@@6418 群设置抽屉各页共用的小件(页头 / 导航行 / 开关行)。几何在 groupSettingsStyles.ts。

const headStyle: CSSProperties = {
  height: 'var(--pane-header-h)', padding: '0 26px', fontSize: 'var(--font-title)', lineHeight: 'var(--lh-title)', fontWeight: 600,
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexShrink: 0, color: 'var(--fg)',
}
const subpageHeadStyle: CSSProperties = { ...headStyle, padding: '0 26px 0 14px' }
// Mobile keeps its natural height and 44px back target; desktop uses the shared pane-header height.
// @@@panel-chrome The bottom rule stays on the phone only: a pushed phone page (back arrow) separates its fixed
// head from the scrolling page with a rule, like the conversation head and the other pushed pages; root pages have
// none. On desktop the head sits under the tab strip, where the only line is the pane seam, so it has no rule.
const mobileHeadStyle: CSSProperties = { ...headStyle, height: 'auto', minHeight: 'var(--phone-header-height)', padding: 'var(--phone-header-inset) 12px', gap: 16, fontSize: '.9375rem', lineHeight: '1.25rem' }
// 标题区撑满返回与动作之间:成员页的话题改名框(flex:1)要住得下。
const headTitleStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }
const mobileHeadTitleStyle: CSSProperties = { ...headTitleStyle, gap: 12 }
const headTitleTextStyle: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const headActionsStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }
const closeStyle: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
  color: 'var(--text-secondary)', width: 24, height: 24, borderRadius: 'var(--radius-document)',
}
const navRowStyle: CSSProperties = {
  ...settingsCenteredRowStyle, gap: 8, cursor: 'pointer', margin: '0 -8px', padding: '13px 8px', borderRadius: 'var(--radius-control)',
}
const fieldRowStyle: CSSProperties = { ...navRowStyle, cursor: 'default' }
const navTitleStyle: CSSProperties = { ...settingsRowLabelStyle, flexShrink: 0 }
const navValueStyle: CSSProperties = {
  flex: 1, minWidth: 0, display: 'flex', justifyContent: 'flex-end', alignItems: 'center',
  // 行尾的值(「未设置协作规则」、成员数)是信息:可读次级字;❌ text-tertiary(= faint,3.35 / 3.12)。
  // Keep controls unclipped: the members row's 「+」 draws its touch area past this box.
  fontSize: 'var(--font-caption)', color: 'var(--muted-fg)', textAlign: 'end', overflowWrap: 'anywhere',
}
// Pulled out by the blank in its own box: the stroke ends where a switch or a select does.
const chevronStyle: CSSProperties = { color: 'var(--faint-fg)', flexShrink: 0, marginInlineEnd: -6 }
const switchStyle: CSSProperties = { marginTop: 2 }
const pageStyle: CSSProperties = { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }
// 二级页从 x:16 滑入,这段位移要裁在栈里:外层抽屉是滚动容器(overflowY:auto ⇒ x 也是 auto),不裁则每进一次
// 二级页抽屉底部都闪一条横向滚动条。clip 不形成滚动容器;竖向照旧由各页 body 自己滚。
const pageViewportStyle: CSSProperties = { ...pageStyle, overflowX: 'clip' }

/** 抽屉页面栈里当前那一页。换页(page 变)即重挂:二级页从右滑入,回一级页只淡入。 */
export function SettingsPageFrame({ page, children }: { page: string; children: ReactNode }) {
  return (
    <div style={pageViewportStyle}>
      <motion.div key={page} data-group-settings-page={page} initial={{ opacity: 0, x: page === 'main' ? 0 : 16 }} animate={{ opacity: 1, x: 0 }} transition={tween(DUR_FAST_MS)} style={pageStyle}>
        {children}
      </motion.div>
    </div>
  )
}

const HEAD_BACK_CLASS = 'window-no-drag-region -ml-1 flex min-w-0 items-center gap-1 rounded-[var(--radius-control)] py-1 pl-1 pr-2 text-start hover:bg-[var(--bg-secondary)]'

/**
 * 抽屉页头。一级页只有标题 + 关闭;二级页左侧多一个返回,右侧可放一个动作(如「完成」)。
 * 右栏里的群公告 / 成员名册从页头开时也用它(没有上一层:桌面只有 ⊗,手机左上返回 = 关)。
 */
export function SettingsPageHead({ title, onBack, onClose, action, mobile, phoneTopic }: {
  /** 字符串按一行省略;其余(带计数、带改名框)由调用方自己排。 */
  title: ReactNode
  onBack?: () => void
  onClose?: () => void
  action?: ReactNode
  /**
   * 移动壳(#1787):页面出口 = 左上返回箭头,触控 44px。群设置在手机上**只有这一个**页头 ——
   * 外层 SettingsDrawer 不再画「← 群设置」,否则二级页会出现两个意思相反的返回。
   */
  mobile?: boolean
  phoneTopic?: boolean
}) {
  const { t } = useTranslation('messaging')
  // 手机上这是一整页,出口只有左上返回:二级页回一级,没有上一层的页(一级页、页头开的右栏)= 关。
  // 安卓返回键同它,❌ 越过去退到会话列表。
  const back = onBack ?? (mobile ? onClose : undefined)
  useBackLayer(back, mobile)
  const titleId = useId()
  const heading = typeof title === 'string' ? <span style={headTitleTextStyle}>{title}</span> : title
  return (
    <div data-phone-header-row={mobile ? '' : undefined} data-phone-topic-settings-head={mobile && phoneTopic || undefined} className={mobile ? 'gg-room-page-head' : undefined} style={mobile ? mobileHeadStyle : onBack ? subpageHeadStyle : headStyle}>
      <div className={mobile ? 'gg-room-page-title' : undefined} style={mobile ? mobileHeadTitleStyle : headTitleStyle}>
        {back && mobile ? <IconButton size="lg" aria-label={t('common.back')} data-phone-page-back="" data-phone-header-round="" onClick={back}><PhoneChatChevronLeft /></IconButton> : null}
        {/* 桌面:箭头和标题是同一颗返回钮,❌ 只让小箭头可点。有返回的页,标题里只有文字,没有控件。 */}
        {back && !mobile ? <ButtonPrimitive type="button" className={HEAD_BACK_CLASS} aria-label={t('common.back')} aria-describedby={titleId} onClick={back}>
          <ChevronLeft className="size-[var(--icon-sm)] shrink-0 text-[var(--muted-fg)]" />
          <span id={titleId} style={headTitleTextStyle}>{title}</span>
        </ButtonPrimitive> : heading}
        <PhoneOwnServerButton when={!!mobile} />
      </div>
      <div className="gg-room-head-actions" style={headActionsStyle}>
        {action}
        {/* 移动壳只有左上返回这一个出口(#1787),二级页也不再画右上 ⊗。 */}
        {onClose && !mobile ? (
          <span role="button" aria-label={t('common.close')} onClick={onClose} style={closeStyle}>
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="12" r="10" /><path strokeLinecap="round" d="m14.5 9.5l-5 5m0-5l5 5" /></g></svg>
          </span>
        ) : null}
      </div>
    </div>
  )
}

/** 进入下一层的行:标题 + 右侧摘要 + chevron。没有 onClick 时是字段行:值本身是控件(备注输入框),不带 chevron。 */
export function SettingsNavRow({ title, value, onClick, testId, icon, rowRef }: {
  rowRef?: React.Ref<HTMLDivElement>
  icon?: ReactNode
  title: string
  value?: ReactNode
  onClick?: () => void
  testId?: string
}) {
  return (
    <div ref={rowRef} className={onClick ? 'gg-row gg-room-row' : 'gg-room-row'} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} data-testid={testId}
      style={onClick ? navRowStyle : fieldRowStyle} onClick={onClick}
      onKeyDown={onClick ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick() } } : undefined}>
      {icon}
      <span className="gg-room-row-label" style={navTitleStyle}>{title}</span>
      <span className="gg-room-row-end" style={navValueStyle}>{typeof value === 'string' ? <span className="min-w-0 line-clamp-2 text-start">{value}</span> : value}</span>
      {onClick ? <ChevronRight className="gg-room-chevron" size={16} style={chevronStyle} /> : null}
    </div>
  )
}

/** One choice of a few. Desktop: the settings pages' select. Phone: the value and ›, like the other rows, over the native picker. */
export function SettingsSelectRow<T extends string>({ title, description, value, options, onChange, testId }: {
  title: string
  description?: string
  value: T
  options: readonly (readonly [value: T, label: string])[]
  onChange: (next: T) => void
  testId?: string
}) {
  const mobile = useMobileShell()
  const descriptionId = useId()
  const items = options.map(([id, label]) => <option key={id} value={id}>{label}</option>)
  const control = { value, 'aria-label': title, 'aria-describedby': description ? descriptionId : undefined, onChange: (event: ChangeEvent<HTMLSelectElement>) => onChange(event.target.value as T) }
  return (
    <div className="gg-room-manage-policy" data-testid={testId} style={description ? settingsRowStyle : settingsCenteredRowStyle}>
      <div>
        <div style={settingsRowLabelStyle}>{title}</div>
        {description ? <div id={descriptionId} className={mobile ? 'sr-only' : undefined} style={settingsRowSubtitleStyle}>{description}</div> : null}
      </div>
      {mobile ? <>
        <span className="gg-room-manage-policy-value" aria-hidden="true"><span className="min-w-0 truncate">{options.find(([id]) => id === value)?.[1]}</span><ChevronRight className="gg-room-chevron" size={16} style={chevronStyle} /></span>
        <select className="gg-room-manage-policy-control" {...control}>{items}</select>
      </> : <span className="shrink-0"><NativeSelect {...control}>{items}</NativeSelect></span>}
    </div>
  )
}

export function SettingsToggleRow({ title, description, ariaLabel, checked, onChange }: {
  title: string
  description?: string
  ariaLabel: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  const descriptionId = useId()
  return (
    <div className="gg-room-setting" style={settingsRowStyle}>
      <div>
        <div style={settingsRowLabelStyle}>{title}</div>
        {description ? <div className="gg-room-setting-description" id={descriptionId} style={settingsRowSubtitleStyle}>{description}</div> : null}
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={ariaLabel} aria-describedby={description ? descriptionId : undefined} style={switchStyle} />
    </div>
  )
}
