import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { readSkillFolders } from './session/main/core/agents/skill-folders'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import type { AcpMcpServer } from './acp-engine-utils'
import type { ExtensionProgram } from './session/main/core/extensions/extension-programs'
import { resolvesInside } from './session/main/core/extensions/path-containment'
import { hostProgramLine, isConfinedToolProgram, programName, type ExtensionManifest } from '@shared/extensions/manifest'

/**
 * What installed extensions give every agent session: their own MCP programs (and skills,
 * see `skills`). Refs #6387 — owner 2026-09-24 chose option B: an extension may ship a local
 * program as an MCP server, injected into sessions like any other.
 *
 * The task side reports the facts (which extensions are enabled and allowed, where they
 * live); this module turns them into the programs gugu runs (extension-programs.ts) and the
 * skills sessions read. Kept pure so every rule below is testable without Electron.
 */

export interface ExtensionAgentContribution {
  extensionId: string
  apiVersion?: number
  networkHosts?: readonly string[]
  manifest?: Pick<ExtensionManifest, 'permissions'>
  /** The manifest's base `name` and its `contributes.instructions`: the App's line in `<gugu_apps>`. */
  name: string
  instructions?: string
  rootDir: string
  dataDir: string
  /** Manifest digest: which version of the extension these programs are. */
  digest: string
  settings?: Record<string, string | boolean>
  settingsInvalid?: true
  /** `full`: its tools are listed natively when a session starts; `progressive`: reached through the catalog. */
  disclosure: 'full' | 'progressive'
  servers: readonly (
    | { name: string; command: string; args?: readonly string[]; env?: Readonly<Record<string, string>> }
    /** F77 A tools module of the bundle, served as MCP by gugu's own runtime; named after its App (F119). */
    | { tools: string; env?: Readonly<Record<string, string>> }
    /** An outdated version of a gugu App (a program gugu itself once hosted): it only says it needs an update. */
    | { name: string; host: 'browser-use' | 'computer-use' }
  )[]
  /** Absolute folder of `<skill>/SKILL.md`, or null. */
  skillsDir: string | null
}

/** An App that gives this session programs or skills, as `<gugu_apps>` names it: one line, its instructions in full. */
export interface ExtensionAgentApp {
  extensionId: string
  name: string
  instructions: string
}

export interface ExtensionSessionMcp {
  /** One gateway entry per program (extension-gateway.ts). */
  servers: AcpMcpServer[]
  skills: ExtensionSkill[]
  /** The Apps whose programs or skills reach this session (in D-30 scope), named once at the opening. */
  apps: ExtensionAgentApp[]
  /** Which extension each program in `servers` came from, by the name the session knows it under. */
  origins: { name: string; extensionId: string }[]
}

/**
 * The skills in one extension's skills folder, read by the one skills-folder reader (`readSkillFolders`). Nothing here
 * throws: app_install, app_check and every session opening call it, and none of them may fail over an App's skills.
 * Each problem is said with its App.
 */
export function readExtensionSkills(extensionId: string, skillsDir: string, onProblem: (message: string) => void): ExtensionSkill[] {
  return readSkillFolders(skillsDir, (message) => onProblem(`extension ${extensionId}: ${message}`))
    .map((skill) => ({ extensionId, ...skill }))
}

/** The name an agent sees the server under — its tools read `mcp__<name>__<tool>`. */
export function extensionServerName(extensionId: string, serverName: string): string {
  return serverName === extensionId ? extensionId : `${extensionId}-${serverName}`
}

export function extensionAgentPrograms(
  contributions: readonly ExtensionAgentContribution[],
  host: {
    /** The program that runs `node` scripts: gugu's own runtime, so nobody has to install Node. */
    nodeExecutable: string
    /** F77 The runtime module that serves an App's tools module as MCP (`gugu-tools.mjs`); null in a build without one. */
    toolsRuntime: string | null
    /** `<scheme>://ext` for this build (links differ between production and Beta). */
    linkPrefix: string
    /** Say, loudly, what was left out of the session and why. */
    onProblem: (message: string) => void
  },
): { programs: ExtensionProgram[]; skills: ExtensionSkill[] } {
  const programs: ExtensionProgram[] = []
  const skills: ExtensionSkill[] = []
  for (const contribution of contributions) {
    if (contribution.settingsInvalid) {
      host.onProblem(`extension ${contribution.extensionId}: configuration is invalid; open the App's settings to repair it or restore defaults`)
      continue
    }
    // 一份 skill 写坏了只丢它自己,文件夹读不了丢这个扩展的全部,都由 readExtensionSkills 说出来、❌ 抛 —— 会话永远要能开。
    if (contribution.skillsDir) skills.push(...readExtensionSkills(contribution.extensionId, contribution.skillsDir, host.onProblem))
    for (const server of contribution.servers) {
      const name = programName(server, contribution.extensionId)
      if ('host' in server) {
        // Kept so the catalog, the App's settings and its pages say it needs an update (extensionPrograms), never run.
        programs.push({ extensionId: contribution.extensionId, server: name, digest: contribution.digest, outdated: true,
          command: hostProgramLine(server.host), args: [], env: {}, cwd: contribution.rootDir, dataDir: contribution.dataDir })
        continue
      }
      let runsOnGuguNode: boolean
      let command: string
      let args: string[]
      if ('tools' in server) {
        // F77 A tools module: gugu's own runtime speaks MCP for it (`gugu-tools.mjs <module>`), the App gives the tools.
        const module = resolvesInside(contribution.rootDir, server.tools)
        if (!module || !existsSync(module) || !host.toolsRuntime) {
          host.onProblem(`extension ${contribution.extensionId}: program ${name} left out of the session: ${
            host.toolsRuntime ? `${server.tools} is not a file of its bundle` : 'this build has no App runtime to serve its tools'}`)
          continue
        }
        runsOnGuguNode = true
        command = host.nodeExecutable
        args = [host.toolsRuntime, module]
      } else {
        runsOnGuguNode = server.command === 'node'
        // `./x` is a program inside the bundle; a bare name is found on PATH (npx, uvx, python3).
        command = runsOnGuguNode
          ? host.nodeExecutable
          : server.command.startsWith('./')
            ? join(contribution.rootDir, server.command.slice(2))
            : server.command
        // An argument naming a file in the bundle (`mcp/server.mjs`) becomes its absolute path.
        args = (server.args ?? []).map((arg) => {
          if (arg.startsWith('-') || isAbsolute(arg)) return arg
          // Same containment check as every other extension-supplied path (sibling folders and
          // symlinks out of the bundle do not count as "in the bundle").
          const inBundle = resolvesInside(contribution.rootDir, arg)
          return inBundle && existsSync(inBundle) ? inBundle : arg
        })
      }
      programs.push({
        extensionId: contribution.extensionId,
        server: name,
        digest: contribution.digest,
        command,
        args,
        env: {
          ...(server.env ?? {}),
          GUGU_EXTENSION_ID: contribution.extensionId,
          GUGU_EXTENSION_DATA_DIR: contribution.dataDir,
          GUGU_EXTENSION_LINK_BASE: `${host.linkPrefix}/${contribution.extensionId}`,
          GUGU_APP_SETTINGS: JSON.stringify(contribution.settings ?? {}),
          // gugu's own runtime is plain Node only with this set; any other program must not inherit it.
          ...(runsOnGuguNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
        cwd: contribution.rootDir,
        dataDir: contribution.dataDir,
        ...(runsOnGuguNode ? { onGuguNode: true as const } : {}),
        confine: isConfinedToolProgram(contribution.apiVersion, server) && host.toolsRuntime
          ? { fsRead: [contribution.rootDir, dirname(host.toolsRuntime), contribution.dataDir], fsWrite: [contribution.dataDir], hosts: [...(contribution.networkHosts ?? [])], declaredHosts: contribution.manifest?.permissions?.network ?? [] }
          : null,
      })
    }
  }
  return { programs, skills }
}

/**
 * The Apps `<gugu_apps>` names: each one whose program gugu actually runs, or whose skills this session reads, with its
 * `instructions` (the schema gives every App with programs or skills one, and no other App). A program
 * `extensionAgentPrograms` left out (its tools module is not in the bundle, this build has no App runtime), or an outdated
 * version's, runs nothing,
 * so an App with nothing else is not named: the opening says only what can run (复核 84 2(d)). Whether its tools are
 * listed natively or reached through the catalog does not matter: the line says what the App is for either way.
 * D-30 scope is the caller's (the same `inScope` the catalog uses).
 */
export function agentAppsOf(
  contributions: readonly ExtensionAgentContribution[],
  programs: readonly ExtensionProgram[],
): ExtensionAgentApp[] {
  const running = new Set(programs.filter((program) => !program.outdated).map((program) => program.extensionId))
  return contributions.flatMap(({ extensionId, name, instructions, skillsDir }): ExtensionAgentApp[] => {
    if (instructions === undefined || (!running.has(extensionId) && skillsDir === null)) return []
    return [{ extensionId, name, instructions }]
  })
}
