/**
 * 开机归属只接受明确答复（登录用户或确认未登录）。渲染层尚在恢复时继续等，受路由的总预算约束。
 * 预算耗尽返回 null，避免尚未确定归属时漏注册自己的会话而误启原生引擎。
 */
/** 单次 IPC 的驻留上限。渲染命令通道自身 30s 超时,越过它对面会先超时,反而拿不到答案。 */
// #5025 The old Promise.race returned the renderer's immediate null during sign-in restoration even with a 60 s timer, misclassifying startup ownership.
const ASK_CHUNK_MS = 20_000

export type BootOwnerAnswer = { decided?: boolean; userId?: string | null } | null

type BootOwnerAsk = (waitMs: number) => Promise<BootOwnerAnswer>

/**
 * 在 `budgetMs` 内拿一个**定了的**归属答案。
 * @returns 已登录 → userId;已确定没人登录 → `null`;预算内仍未定 → `null`(与「没登录」在返回值上同形,
 *          因为两者的兜底一致:都不该按某个账号去过滤。区分只在 ask 那一层需要,这里不再传播。)
 */
export async function resolveBootOwner(ask: BootOwnerAsk, budgetMs: number): Promise<string | null> {
  const deadline = Date.now() + budgetMs
  const poll = async (): Promise<string | null> => {
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return null
      let answer: BootOwnerAnswer
      try {
        answer = await ask(Math.min(remaining, ASK_CHUNK_MS))
      } catch {
        // 传输坏了(窗口还没建/已销毁)也是「不知道」。❌ 别重试到把路由拖死。
        return null
      }
      if (answer?.decided) return answer.userId ?? null
    }
  }
  // 外层闸:ask 在渲染进程就绪前会先等就绪,那一等有它自己的 30s 预算,可能远超我们的。
  // 路由等着这份结果,所以预算到点就必须交卷。
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), budgetMs) })
  return Promise.race([poll(), budget]).finally(() => clearTimeout(timer))
}

export function createBootOwnerReader(
  readServerAuth: () => { signedInUserId(): string | null } | null,
  invokeRendererAuth: (method: string, params: unknown) => Promise<unknown>,
): (budgetMs: number) => Promise<string | null> {
  return budgetMs => resolveBootOwner(waitMs => {
    const serverAuth = readServerAuth()
    return serverAuth
      ? Promise.resolve<BootOwnerAnswer>({ decided: true, userId: serverAuth.signedInUserId() })
      : (invokeRendererAuth('getSessionOwner', { waitMs }) as Promise<BootOwnerAnswer>)
  }, budgetMs)
}
