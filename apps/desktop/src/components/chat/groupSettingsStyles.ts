import type { CSSProperties } from 'react'

// @@@6418 群设置抽屉各页共用的几何。行距、字号、分区线沿用原 GroupMembersSection 的那一套
// (2026-09-22 design.md:行靠 padding 节奏,线只留在分区标题上),拆成多页后每页照用,❌ 各页各拍一套。
// 单独成文件:react-refresh 要求组件文件只导出组件。
// 分区标题、行下说明、行尾的值都是要读的信息:可读次级字 --muted-fg(≥4.5);❌ text-tertiary(= faint,暗 card 上 3.35)。
// @@@panel-chrome 分区之间只靠留白(面板外壳规则:线只留给分栏缝);字样与 SectionLabel 同一套(caption 12/18 medium)。

export const settingsSectionLabelStyle: CSSProperties = {
  fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', fontWeight: 'var(--font-weight-medium)', color: 'var(--muted-fg)',
  margin: 'var(--spacing-2xl) 0 var(--spacing-xs)',
}
/** The irreversible action at the bottom of a settings page (dissolve or leave a group, delete a topic): menu-table.ts @@@menu-order. */
export const settingsDangerRowStyle: CSSProperties = {
  marginTop: 20, textAlign: 'center', color: 'var(--danger-fg)', fontSize: 'var(--font-body)', fontWeight: 500,
  cursor: 'pointer', padding: 11, borderRadius: 'var(--radius-xl)', background: 'var(--danger-tint)',
}
const managementSettingsRowStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
  margin: '0 -8px', padding: '13px 8px', borderRadius: 'var(--radius-control)', cursor: 'pointer',
  fontSize: 'var(--font-body)', fontWeight: 500, color: 'var(--fg)',
}
export const managementSettingsDangerRowStyle: CSSProperties = { ...managementSettingsRowStyle, color: 'var(--danger-fg)' }
export const settingsRowStyle: CSSProperties = {
  display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '10px 0',
}
export const settingsCenteredRowStyle: CSSProperties = { ...settingsRowStyle, alignItems: 'center' }
export const settingsRowTitleStyle: CSSProperties = {
  fontSize: 'var(--font-body)', fontWeight: 500, color: 'var(--fg)',
}
/** A row's words: as heavy as the details page's own rows (400); the phone's rows set the variable to 500. */
export const settingsRowLabelStyle: CSSProperties = { ...settingsRowTitleStyle, fontWeight: 'var(--settings-row-weight, 400)' }
/** A row's small print: 12/18; the phone's pages set the variables to 14/20. */
export const settingsRowSubtitleStyle: CSSProperties = {
  fontSize: 'var(--settings-note-size, var(--font-caption))', color: 'var(--muted-fg)', marginTop: 2, lineHeight: 'var(--settings-note-line, var(--lh-caption))',
}
export const settingsReadOnlyBoxStyle: CSSProperties = {
  border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)', padding: 13,
  fontSize: 'var(--font-body)', color: 'var(--fg)', lineHeight: 1.6,
  background: 'var(--card)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
}
export const settingsTextareaStyle: CSSProperties = {
  width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 180,
  border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)', padding: 13,
  fontSize: 'var(--font-body)', color: 'var(--fg)', lineHeight: 1.6,
  background: 'var(--card)', outline: 'none', fontFamily: 'inherit',
}
export const settingsInputStyle: CSSProperties = {
  width: 64, height: 'var(--control-h-md)', boxSizing: 'border-box', textAlign: 'right', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-control)', padding: '0 10px',
  fontSize: 'var(--font-body)', color: 'var(--fg)', background: 'var(--card)', outline: 'none', fontFamily: 'inherit',
}
export const settingsMutedTextStyle: CSSProperties = { fontSize: 'var(--font-body)', color: 'var(--muted-fg)', flexShrink: 0 }
export const settingsErrorStyle: CSSProperties = { padding: '8px 0 0', fontSize: 'var(--font-caption)', color: 'var(--danger-fg)' }
// Keep the inset consistent across the pages in each stack.
export const settingsBodyStyle: CSSProperties = { flex: 1, overflowY: 'auto', padding: '8px 26px 26px' }
export const settingsMobileBodyStyle: CSSProperties = { ...settingsBodyStyle, padding: '8px 20px max(32px, env(safe-area-inset-bottom))', fontSize: '.9375rem', lineHeight: '1.25rem', overflowWrap: 'anywhere', overscrollBehavior: 'contain' }
