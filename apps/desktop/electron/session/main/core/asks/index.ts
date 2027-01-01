/**
 * Ask: one question that stops an agent until a person answers. Not every wait for a person is an Ask:
 * device needs_confirmation results and social invitations stay outside it.
 * An Ask's session timeline owns the Settlement. Desktop/phone cards, installation sheets,
 * browser cards, Needs you and attention dots are views, never independent queues.
 * Host sources call ask(); runtime sources synchronize into that same timeline.
 * Register every source in sources.ts. respond() keeps the existing first-answer-wins
 * settlement and runtime delivery; it lives in session-timeline/service, the host handler in ask.ts.
 * Every Ask's start and end also go to ask-cards.ts, which keeps its card in the group the agent is working for.
 * This module owns deadlines, cancellation and archive withdrawal. Callers keep no clock.
 * A question a harness asked with its own tool and did not wait for is also withdrawn once the person speaks to the session.
 */
export { amend, ask, withdrawAll, withdrawHarnessQuestions, type AskAnswer, type AskResult } from './ask';
