import { createHash } from 'node:crypto';
import { chmod, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { atomicWriteText } from '@gugu/core/local/state/paths';
import { listAgents } from '@gugu/core/local/state/agents';
import { agentsForOwner } from '@gugu/core/local/state/agentOwner';
import { pluginIdForAgentType } from '@gugu/core/agentTypes';
import { readAgentMemoryDocuments } from '@gugu/session-core/agents/plugins';
import { createPluginFs } from './plugin-fs';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { getPlugin } from './plugin-registry';
import { resolveAgentHomeRoot } from './agent-home';

/** One instruction file an engine reads by itself: its absolute path, name, folder, text and the text's hash. */
export type InstructionFile = { path: string; name: string; folder: string; text: string; rev: string };

export type AgentInstructionFiles =
  | { state: 'ready'; project: InstructionFile[]; global: InstructionFile[] }
  /** Its engine declares no instruction files here (no plugin by that id). */
  | { state: 'unknown'; engine: string }
  /** The agent does not live on this machine (no roster record). */
  | { state: 'none' };

/** The agent as this machine's roster has it: its engine and the folder its session works in. */
async function agentHere(agentUserId: string): Promise<{ providerId: string; folder: string } | null> {
  const rows = agentsForOwner(await listAgents(process.env), null).filter(agent => agent.gugu_user_id === agentUserId);
  if (rows.length > 1) throw new Error(`instruction files: agent ${agentUserId} has ${rows.length} roster records here`);
  return rows[0] ? { providerId: pluginIdForAgentType(rows[0].agent_type), folder: rows[0].path } : null;
}

/**
 * The instruction files an agent's engine reads by itself (its `capabilities.memory`: `CLAUDE.md`, `AGENTS.md`,
 * `.cursor/rules`…), in the folder its session works in and in the engine's home, as they are on this machine now.
 * Declared files that are not there are left out. A project's files can be written back (`writeInstructionFile`); the
 * engine's home ones are only read.
 */
export async function readInstructionFiles(agentUserId: string): Promise<AgentInstructionFiles> {
  const agent = await agentHere(agentUserId);
  if (!agent) return { state: 'none' };
  if (!pluginRegistry.get(agent.providerId)) return { state: 'unknown', engine: agent.providerId };
  return { state: 'ready', ...await filesOf(agent.providerId, agent.folder) };
}

async function filesOf(providerId: string, folder: string): Promise<{ project: InstructionFile[]; global: InstructionFile[] }> {
  const descriptor = getPlugin(providerId).capabilities.memory;
  const read = async (scope: 'project' | 'global', root: string) =>
    (await readAgentMemoryDocuments(descriptor, scope, createPluginFs(root)))
      .flatMap(({ path, content }) => content === null ? [] : [fileAt(posix.join(root, path), content)]);
  const [project, global] = await Promise.all([read('project', folder), resolveAgentHomeRoot(providerId).then(root => read('global', root))]);
  return { project, global };
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

function fileAt(path: string, text: string): InstructionFile {
  return { path, name: posix.basename(path), folder: posix.dirname(path), text, rev: hashOf(text) };
}

export type WriteInstructionFileResult = { ok: true; rev: string } | { ok: false; why: 'conflict' };

const writing = new Map<string, Promise<unknown>>();

/**
 * Writes one of the agent's project instruction files when it is still at `from` (the hash it was edited from): one
 * changed in between (by its engine, an editor, another device) refuses it. Only a project file `readInstructionFiles`
 * lists for this agent is written; any other path is refused loudly.
 */
export function writeInstructionFile(agentUserId: string, path: string, text: string, from: string): Promise<WriteInstructionFileResult> {
  // One write at a time per file: the check and the write are one step.
  const previous = writing.get(path) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async (): Promise<WriteInstructionFileResult> => {
    const files = await readInstructionFiles(agentUserId);
    const current = files.state === 'ready' ? files.project.find(file => file.path === path) : undefined;
    if (!current) throw new Error(`instruction files: ${path} is not an instruction file of agent ${agentUserId}'s folder`);
    if (current.rev !== from) return { ok: false, why: 'conflict' };
    // A project's file keeps its mode (the atomic write makes it 0600).
    const { mode } = await stat(path);
    await atomicWriteText(path, text);
    await chmod(path, mode & 0o7777);
    return { ok: true, rev: hashOf(text) };
  });
  writing.set(path, next);
  void next.finally(() => { if (writing.get(path) === next) writing.delete(path); }).catch(() => {});
  return next;
}
