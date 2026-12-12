import type { SessionTranslate } from '@renderer/localization/use-session-messages'

const unnamed = [0, 1, 2, 3, 4, 5, 6] as const
const named = [7, 8, 9] as const

function createCallGreetingPicker() {
  let previous: (typeof unnamed | typeof named)[number] | undefined
  return (translate: SessionTranslate, displayName?: string | null): string => {
    const name = displayName?.replace(/\p{C}+/gu, ' ').trim().replace(/\s+/gu, ' ')
    const canUseName = name && Array.from(name).length <= 40
    const pool = canUseName ? [...unnamed, ...named] : unnamed
    const choices = pool.filter(index => index !== previous)
    const index = choices[Math.floor(Math.random() * choices.length)]!
    previous = index
    return translate(`voice.call.greeting.${index}`, index >= 7 && name ? { name } : undefined)
  }
}

export const pickCallGreeting = createCallGreetingPicker()
