/**
 * @@@channel-names — the one place a chat channel's name is made (delivery contract, option b, design lead 11-29).
 *
 * A conversation's shared channels carry its channel version: whenever anyone loses the right to read it (removed,
 * left, archived, an agent's session archived) the server moves everyone still in it to version n+1 and refuses the
 * old name, so a removed reader cannot keep listening. The version comes with every row read (`channel_v`) and with
 * `moved {chat_id, v}`. My own channel is not shared and has no version.
 */
export const userChannel = (userId: string): string => `user:${userId}`

/** A group's head channel: its and its topics' list events. */
export const headChannel = (groupId: string, version: number): string => `chat:${groupId}:v${version}:head`

/** A conversation's own channel, while it is open. */
export const chatChannel = (chatId: string, version: number): string => `chat:${chatId}:v${version}`
