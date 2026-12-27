import { i18n } from '../i18n/runtime'
import { inLanguage, inTheme } from '../lib/brand'
import { useBrand } from '../lib/brand-react'

/** The brand over the error screen; a component of its own, as the boundary is a class and cannot read it by hook. */
export function AppErrorBrand() {
  const worn = useBrand()
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
      {/* 装饰图：紧邻文本已给出品牌名，alt 留空避免读屏重复 */}
      <img
        src={inTheme(worn.iconSmall)}
        alt=""
        draggable={false}
        style={{ width: 28, height: 28, objectFit: 'contain', display: 'block' }}
      />
      <span style={{ fontSize: 'var(--font-heading)', lineHeight: 'var(--lh-heading)', fontWeight: 600 }}>{inLanguage(worn.name, i18n.language)}</span>
    </div>
  )
}
