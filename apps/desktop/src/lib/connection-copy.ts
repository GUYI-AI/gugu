import enUSConnections from '@/i18n/locales/en-US/connections'
import zhCNConnections from '@/i18n/locales/zh-CN/connections'
import { registerLocaleNamespace } from '@/i18n/runtime'

registerLocaleNamespace('connections', {
  'zh-CN': zhCNConnections,
  'en-US': enUSConnections,
})
