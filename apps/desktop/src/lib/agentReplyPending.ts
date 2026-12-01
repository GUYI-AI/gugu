/** 它住的云电脑此刻怎样;不住在云电脑上 = null。`since` = 管家说进入这个状态的时刻(毫秒;不知道 = null)。 */
export type AgentCloudState = { presence: 'asleep' | 'waking' | 'awake'; since: number | null } | null
