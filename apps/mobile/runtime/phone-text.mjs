import { hostCatalog, isResolvedLocale } from '../../desktop/shared/host-localization.ts'

// One process runs one owner's host, so its language is one value. The App sends it with the host's configuration; one
// saved before the App did so has none, and the App sends a new one within a heartbeat.
let locale = 'zh-CN'

export function setPhoneLanguage(language) { if (isResolvedLocale(language)) locale = language }

/** What the phone host says to the person, in the App language. Read it when the sentence is needed, not on load. */
export const phoneText = () => hostCatalog(locale).phoneHost
