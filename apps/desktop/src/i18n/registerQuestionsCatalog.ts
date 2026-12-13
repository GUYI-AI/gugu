import enUSQuestions from './locales/en-US/questions'
import zhCNQuestions from './locales/zh-CN/questions'
import { registerLocaleNamespace } from './runtime'

registerLocaleNamespace('questions', {
  'zh-CN': zhCNQuestions,
  'en-US': enUSQuestions,
})
