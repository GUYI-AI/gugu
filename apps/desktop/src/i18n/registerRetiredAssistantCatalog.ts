import enUSRetiredAssistant from './locales/en-US/retiredAssistant'
import zhCNRetiredAssistant from './locales/zh-CN/retiredAssistant'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('retiredAssistant', {
  'zh-CN': zhCNRetiredAssistant,
  'en-US': enUSRetiredAssistant,
})
