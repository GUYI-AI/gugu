import { LOCALE_CHANGED_EVENT, isSupportedLocale, preferHostLanguages, resolveLocale, type LocaleSnapshot } from '../../../shared/locale'
import { STORED_PREFERENCES, firstDevicePreferences } from '../../../shared/device-preferences'
import { brand, inLanguage } from '../brand'

// The HTML startup runs before React. Reuse its locale resolver without pulling
// the React i18n provider into this early entry point.
export function mountStartupSlogan(host: HTMLElement): () => void {
  const slogan = document.createElement('p')
  slogan.setAttribute('data-startup-slogan', '')
  const update = (event?: Event) => {
    const detail = (event as CustomEvent<LocaleSnapshot> | undefined)?.detail
    const bridge = window.guguHostLocale
    const hostLanguages = event?.type === 'languagechange' && bridge?.readSystemLanguages
      ? bridge.readSystemLanguages() : bridge?.systemLanguages
    const languages = preferHostLanguages(hostLanguages,
      navigator.languages?.length ? navigator.languages : [navigator.language])
    const locale = isSupportedLocale(detail?.resolvedLocale) ? detail.resolvedLocale
      : resolveLocale(firstDevicePreferences(window).locale, languages)
    slogan.lang = locale
    // The sign-in page breaks the line; here it is one line, and Chinese needs no space where it was broken.
    slogan.textContent = inLanguage(brand().slogan, locale).replaceAll('\n', locale === 'zh-CN' ? '' : ' ')
  }
  const onStorage = (event: StorageEvent) => { if (event.key === STORED_PREFERENCES.locale.key || event.key === null) update() }
  update()
  host.append(slogan)
  window.addEventListener(LOCALE_CHANGED_EVENT, update)
  window.addEventListener('languagechange', update)
  window.addEventListener('storage', onStorage)
  return () => {
    slogan.remove()
    window.removeEventListener(LOCALE_CHANGED_EVENT, update)
    window.removeEventListener('languagechange', update)
    window.removeEventListener('storage', onStorage)
  }
}
