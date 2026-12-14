/** 运行位置:按需伸缩的云端 / 已连接的本机。 */
export type AssistantHomeKind = 'cloud' | 'computer'

/** 只按 GUGU_CLOUD_COMPUTER 区分云电脑；本机也能运行 Linux server。 */
export function assistantHomeKind(env: Readonly<Record<string, string | undefined>>): AssistantHomeKind {
  return env.GUGU_CLOUD_COMPUTER === '1' ? 'cloud' : 'computer'
}
