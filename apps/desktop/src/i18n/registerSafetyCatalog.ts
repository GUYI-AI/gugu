import enUSSafety from './locales/en-US/safety'
import zhCNSafety from './locales/zh-CN/safety'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('safety', {
  'zh-CN': zhCNSafety,
  'en-US': enUSSafety,
})
