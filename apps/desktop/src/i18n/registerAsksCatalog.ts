import enUSAsks from './locales/en-US/asks'
import zhCNAsks from './locales/zh-CN/asks'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('asks', {
  'zh-CN': zhCNAsks,
  'en-US': enUSAsks,
})
