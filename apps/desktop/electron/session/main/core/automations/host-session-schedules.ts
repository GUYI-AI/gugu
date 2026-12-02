/**
 * #7199 个人助理搬走:它在这条会话上排的已安排(schedule_create)一并撤掉 —— 目标那边按搬家前读到的清单重建。
 * 返回撤了几条;一条都没有 = 0。
 */
export async function removeSessionSchedules(sessionId: string): Promise<number> {
  const { listAgentSchedules } = await import('@main/core/automations/repo')
  const { automationsService } = await import('@main/core/automations/automations-service')
  const schedules = await listAgentSchedules(sessionId)
  for (const schedule of schedules) await automationsService.deleteAutomation(schedule.id)
  return schedules.length
}
