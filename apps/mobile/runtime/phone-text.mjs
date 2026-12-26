import { hostCatalog, hostText } from '../../desktop/shared/host-localization.ts'
import { isSupportedLocale, resolveSystemLocale } from '../../desktop/shared/locale.ts'

// One process runs one owner's host, so its language is one value. The App sends it with the host's configuration, on
// every heartbeat from the moment it opens; until one has come, the phone's own languages decide, as they do in the App.
let locale = resolveSystemLocale((globalThis.process?.env?.GUGU_SYSTEM_LANGUAGES ?? '').split(','))

export function setPhoneLocale(value) { if (isSupportedLocale(value)) locale = value }

export const phoneLocale = () => locale

/** The words of the App language. Read them when the sentence is needed, not on load. */
export const phoneCatalog = () => hostCatalog(locale)

/** What the phone host says to the person. */
export const phoneText = () => phoneCatalog().phoneHost

/** What the person answered on a confirmation card, in their chat. What the model is told of it is appended to the turn. */
export const confirmationWords = (optionId, question) => hostText(optionId === 'approve' ? phoneText().questions.confirmationApproved : phoneText().questions.confirmationDeclined, { question })
