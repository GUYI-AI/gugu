import { registerLocaleNamespace } from '@gugu/edition-api/i18n'
import zh from './locales/zh-CN/accountMigration'
import en from './locales/en-US/accountMigration'

registerLocaleNamespace('accountMigration', { 'zh-CN': zh, 'en-US': en })
