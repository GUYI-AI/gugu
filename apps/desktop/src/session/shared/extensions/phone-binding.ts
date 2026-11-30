/**
 * API 49: an App listing `phone` may declare the conversation binding (#1927). Until 48 a binding of any action made the
 * App desktop-only. A phone has no picker and binds no conversation: its binding verbs are not answered there
 * (framed-host.ts lists what a phone answers), so an App's binding stays a computer's.
 */
export const PHONE_BINDING_API_VERSION = 49;
