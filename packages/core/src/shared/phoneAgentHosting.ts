/**
 * Whether a phone may run agents itself (its bundled Node + Pi host). Off by the product owner's decision: phones create
 * and use agents that run on computers and servers. Setting this to true restores the whole feature: every entry, the
 * native host's start and phones as a run target read this one switch.
 */
export const PHONE_AGENT_HOSTING: boolean = false
