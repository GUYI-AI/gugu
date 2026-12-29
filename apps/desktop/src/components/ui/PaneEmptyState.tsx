// 面板空状态的统一形态：54×54 透明图标槽 + 说明文字（可选第二行引导）。
// 尺寸一律取 tokens 刻度：原先圆角 16px、字号裸写 13/11，都绕开了 --radius-*/--font-*，
// 而这组件是五处面板共用的，一处漂移就是全 app 漂移。
// 消息侧栏 / 聊天主面板 / 通讯录右栏共用——改样式只改这里。
// icon 可省(#6264 设置 → 设备):design.md 的 Reject 列表点名「icons dropped into tinted tiles」,
// 新调用点不带图标,只留说明文字;存量调用点照旧。
// art:页面级的大空白(加联系人、加群、新的请求、没找到)放一张点阵插画(ui/Illustration),不进图标槽;
// 这时 caption 升为标题、hint 是正文一句,下面接一个出口(action)。高度不够时画先缩,字和按钮不动。
export function PaneEmptyState({ icon, art, caption, hint, action, captionAs: Caption = 'div', spacing = 'standard', hintClassName }: {
  icon?: React.ReactNode; art?: React.ReactNode; caption: string; captionAs?: 'div' | 'h2'; hint?: string; action?: React.ReactNode
  spacing?: 'standard' | 'caller'; hintClassName?: string
}) {
  if (art) return (
    <div className="flex max-h-full min-h-0 flex-col items-center gap-2 text-center">
      {art}
      <div className="mt-3 text-[length:var(--font-title)] font-semibold leading-[var(--lh-body)] text-[var(--fg)]">{caption}</div>
      {hint && <div className="max-w-[420px] text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--text-secondary)]">{hint}</div>}
      {action && <div className="mt-2 flex flex-wrap items-center justify-center gap-3">{action}</div>}
    </div>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: spacing === 'standard' ? 8 : 0 }}>
      {icon && (
        <div aria-hidden className="grid size-[54px] place-items-center">
          {icon}
        </div>
      )}
      <Caption className="text-[length:var(--font-body)] text-[var(--text-secondary)]">{caption}</Caption>
      {hint && <div className={hintClassName} style={{ fontSize: 'var(--font-caption)', color: 'var(--text-secondary)' }}>{hint}</div>}
      {action}
    </div>
  )
}
