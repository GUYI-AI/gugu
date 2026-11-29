/** @@@channel-names — the one place a chat channel's name is made (delivery contract §3). */
export const userChannel = (userId: string): string => `user:${userId}`

/** A group's head channel: its and its topics' list events. */
export const headChannel = (groupId: string): string => `chat:${groupId}:head`

/** A conversation's own channel, while it is open. */
export const chatChannel = (chatId: string): string => `chat:${chatId}`
