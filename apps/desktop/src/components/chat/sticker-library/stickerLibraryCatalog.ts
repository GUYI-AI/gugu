import english from '@/i18n/locales/en-US/stickerLibrary'
import chinese from '@/i18n/locales/zh-CN/stickerLibrary'
import { registerLocaleNamespace } from '@/i18n/runtime'

registerLocaleNamespace('stickerLibrary', { 'en-US': english, 'zh-CN': chinese })
