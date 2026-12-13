import enUSLinks from './locales/en-US/links'
import zhCNLinks from './locales/zh-CN/links'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('links', {
  'zh-CN': zhCNLinks,
  'en-US': enUSLinks,
})
