import enUSCloudComputers from './locales/en-US/cloudComputers'
import zhCNCloudComputers from './locales/zh-CN/cloudComputers'
import { registerLocaleNamespace } from './runtime'

// This catalog loads on demand. Keep payer labels an installed edition has already registered.
registerLocaleNamespace('cloudComputers', {
  'zh-CN': zhCNCloudComputers,
  'en-US': enUSCloudComputers,
}, false)
