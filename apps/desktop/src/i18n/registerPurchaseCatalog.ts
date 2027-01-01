import enUSPurchase from './locales/en-US/purchase'
import zhCNPurchase from './locales/zh-CN/purchase'
import { registerLocaleNamespace } from './runtime'

// This catalog loads with the payment sheet.
registerLocaleNamespace('purchase', {
  'zh-CN': zhCNPurchase,
  'en-US': enUSPurchase,
}, false)
