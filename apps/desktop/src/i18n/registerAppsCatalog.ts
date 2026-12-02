import enUSApps from './locales/en-US/apps'
import zhCNApps from './locales/zh-CN/apps'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('apps', {
  'zh-CN': zhCNApps,
  'en-US': enUSApps,
})
