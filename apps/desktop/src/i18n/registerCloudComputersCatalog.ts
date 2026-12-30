import enUSCloudComputers from './locales/en-US/cloudComputers'
import zhCNCloudComputers from './locales/zh-CN/cloudComputers'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('cloudComputers', {
  'zh-CN': zhCNCloudComputers,
  'en-US': enUSCloudComputers,
})
