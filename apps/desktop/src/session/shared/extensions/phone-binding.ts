/**
 * API 49: the conversation binding (#1927) on a phone. Until 48 a binding of any action made the App desktop-only
 * (#1995: the binding store and its picker were the desktop main process's); from 49 an App listing `phone` could declare
 * it, for the one binding a phone made — the retired personal assistant's App. Since that retirement (12-01) the binding is
 * the desktop's again: publishing and installing refuse its capabilities for the phone (app-platforms.ts), and a phone host
 * answers its calls `unsupported` (phoneAppHost.ts). The version stays: an App of 49 or later parses as it did.
 */
export const PHONE_BINDING_API_VERSION = 49;
