import { sessionBootTasks } from '@main/core/boot-tasks'
import { getProjectById, getProjects } from '@main/core/projects/operations/getProjects'
import { openProject } from '@main/core/projects/operations/openProject'
import { machineLocalProjectsOf } from '@main/core/projects/project-public-id'

/**
 * 把登记过的项目全部打开 —— 渲染层启动时做的那件事(project-manager.ts 的 `_doLoad` → 每个项目 mountProject)。
 * 主进程里二十多处「取项目」都假定项目已被打开;桌面上渲染层一启动就替它们打开了,
 * 没有渲染层的咕咕 server(#6264)没人开,重启后第一条消息就报 `Project … not found`。
 * 各项目各自兜错(打不开的只记日志),与渲染层 allSettled 同一语义。
 */
export async function openAllEmdashProjects(): Promise<void> {
  const projects = await getProjects()
  const results = await Promise.allSettled(projects.map((project) => openProject(project.id)))
  results.forEach((result, index) => {
    const project = projects[index]!
    if (result.status === 'rejected') {
      sessionBootTasks.record('project-open', project.id, result.reason)
    } else if (!result.value.success) {
      sessionBootTasks.record('project-open', project.id, result.value.error)
    }
  })
}

/**
 * @@@sessionpage TASKPAGE-FUSION — a project's display name, for the gugu host to name the chat group it
 * mirrors that project onto (session-page spec ⑨「项目 = 群」). Read-only projection at the module boundary so
 * the host never deep-imports the session backend's projects/DB layer (owner #43). Returns null for an unknown id; the
 * host falls back to an id-derived name rather than failing a session start over a cosmetic lookup.
 */
export async function emdashProjectName(projectId: string): Promise<string | null> {
  const project = await getProjectById(projectId)
  return project?.name ?? null
}

export async function emdashProjectRoot(projectId: string): Promise<string | null> { return (await getProjectById(projectId))?.path ?? null }

/** This device's project for a chat, as the account records it (device_projects): the same pick an agent's project:<chat> gets. */
export async function emdashProjectOfGroup(chatId: string): Promise<string | undefined> { return (await machineLocalProjectsOf(chatId))[0] }
