import { setBrowserCorsRelaxationSettings } from '@main/core/browser/browser-profile-session';
import type { AppSettings } from '@shared/core/app-settings';
import { applyKeyboardSettings } from './keyboard-settings';
import { APP_SETTINGS_SCHEMA_MAP } from './schema';

/**
 * @@@window-settings - Settings of the account that take effect in the window: its menu and shortcuts, and the web pages it
 * draws. Its page tells it each value and each change (tell-window-settings.ts).
 */
export function applyWindowSettings(settings: Partial<Pick<AppSettings, 'keyboard' | 'browser'>>): void {
  if (settings.keyboard !== undefined) applyKeyboardSettings(APP_SETTINGS_SCHEMA_MAP.keyboard.parse(settings.keyboard));
  if (settings.browser !== undefined) setBrowserCorsRelaxationSettings(APP_SETTINGS_SCHEMA_MAP.browser.parse(settings.browser));
}
