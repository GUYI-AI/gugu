// CLI arg (preferred): --user-data-dir=/path/to/dir ; env fallback: GUGU_USER_DATA_DIR=/path/to/dir
export function getArgValue(flag: string): string | undefined {
  const arg = process.argv.find((a) => a.startsWith(`${flag}=`))
  return arg ? arg.slice(flag.length + 1) : undefined
}

// 会话页那侧把 override.env 合进 Record<string, string> 再交给 pty;NodeJS.ProcessEnv 的值类型是
// string | undefined,过不了编译期契约(@@@4865 之前被运行时 createRequire 的 cast 掩住)。
// 运行时 process.env 从不含 undefined 值(赋 undefined 会被转成字符串),这里只是把类型说实。
export function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value
  return out
}
