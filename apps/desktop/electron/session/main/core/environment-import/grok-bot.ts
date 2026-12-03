import { join } from 'node:path';
import { oneLine, serverAddress } from '@shared/core/session-import/import-text';
import {
  GrokImportError, memoryNotes, mergeGrokBots, parseGrokExport,
  type GrokBot, type GrokRoutine,
} from '@shared/core/session-import/grok-bot/grok-import';
import type { ExternalConversation } from '@shared/core/session-import/external-conversation-import';
import type { AgentSource, ImportedAgent } from './agent-folders';
import { grokChatMessages } from './grok-bot/grok-history';
import { availableGrokChats, lookForGrokBot, readGrokChat } from './grok-bot/grok-local';
import { thisMachine, type SetupMachine } from './setup-machine';

/**
 * Grok Bot keeps a Bot in its own cloud account; the Bot writes its own export (the message in grok-import.ts) into
 * Downloads. Each Bot there becomes one agent folder (agent-folders.ts); its chat, from the Grok Bot app's cache on this
 * computer, becomes read-only history (readGrokChats).
 */
function readBots(machine: SetupMachine) {
  const refused: { file: string; code: string }[] = [];
  const skillFiles = new Map<string, string>();
  const bots = lookForGrokBot(machine).files.flatMap(file => {
    try {
      const parsed = parseGrokExport(file.text);
      for (const bot of parsed) for (const skill of bot.skills) {
        const key = JSON.stringify([bot.name.toLowerCase(), skill]);
        if (!skillFiles.has(key)) skillFiles.set(key, join(machine.home, 'Downloads', file.name));
      }
      return parsed;
    } catch (error) {
      refused.push({ file: file.name, code: error instanceof GrokImportError ? error.code : 'unreadable' });
      return [];
    }
  });
  return { bots: mergeGrokBots(bots).sort((a, b) => a.name.localeCompare(b.name)), refused, skillFiles };
}

function routineLines(routine: GrokRoutine): string[] {
  const when = [routine.when, routine.cron && `\`${routine.cron}\``, routine.timeZone].filter(Boolean).join(' · ');
  return [
    `### ${oneLine(routine.name) || 'Routine'}`, '',
    `- Trigger: ${routine.trigger || 'schedule'}${routine.details ? ` (${oneLine(routine.details)})` : ''}`,
    ...(when ? [`- When: ${when}`] : []),
    ...(routine.paused ? ['- Paused in Grok Bot'] : []),
    ...(routine.skills.length ? [`- Skills: ${routine.skills.join(', ')}`] : []),
    '', routine.instruction, '',
  ];
}

function asAgent(bot: GrokBot, skillFiles: Map<string, string>): ImportedAgent {
  const routines = bot.routines.filter(routine => routine.instruction);
  const memory = memoryNotes(bot);
  return {
    name: bot.name, title: bot.title, description: bot.description, instructions: bot.instructions,
    notes: routines.length ? [['## Routines from Grok Bot', '',
      'These ran in Grok Bot. Nothing here starts them on its own: set up again the ones that are still wanted.', '',
      ...routines.flatMap(routineLines)].join('\n')] : [],
    memory: memory.text ? { count: memory.count, text: memory.text } : null,
    skills: bot.skills.map(skill => ({ name: skill.name, description: skill.description, body: skill.instructions, path: skillFiles.get(JSON.stringify([bot.name.toLowerCase(), skill]))! })),
    apps: bot.apps.map(app => {
      const address = app.mcpUrl ? serverAddress(app.mcpUrl) : null;
      const where = address ? `MCP server ${address}` : app.mcpUrl ? 'MCP server (address left out: it carried a key)' : 'connected app';
      return { name: app.name, where: `${where}${app.headerNames.length ? `; headers to fill in: ${app.headerNames.join(', ')}` : ''}` };
    }),
  };
}

export const grokBotSource: AgentSource = {
  id: 'grok-bot', label: 'Grok Bot', folder: 'Grok Bots',
  read(machine) {
    const { bots, refused, skillFiles } = readBots(machine);
    return { agents: bots.map(bot => asAgent(bot, skillFiles)), refused };
  },
};

/**
 * Each exported Bot's chat that the Grok Bot app keeps on this computer, as read-only history; null when the app is not
 * here. Only the roster and the chat slices of the exported Bots are opened (grok-local.ts).
 */
export function scanGrokChats(machine: SetupMachine = thisMachine()) {
  return availableGrokChats(machine, readBots(machine).bots.map(bot => bot.name));
}

export function readGrokChats(machine: SetupMachine = thisMachine(), selected?: ReadonlySet<string>,
  onError?: (sourceId: string, error: unknown) => void): ExternalConversation[] | null {
  const chats = readBots(machine).bots.filter(bot => !selected || selected.has(bot.name.toLowerCase())).flatMap(bot => {
    try { return [{ bot, chat: readGrokChat(machine, bot.name) }]; }
    catch (error) {
      if (!onError) throw error;
      onError(bot.name.toLowerCase(), error);
      return [];
    }
  });
  if (chats.length && chats.every(({ chat }) => 'reason' in chat && chat.reason === 'noApp')) return null;
  return chats.flatMap(({ bot, chat }) => {
    if ('reason' in chat) return [];
    const messages = grokChatMessages(chat.entries).map(message => ({
      role: message.role === 'user' ? 'user' as const : 'assistant' as const, text: message.text, at: message.at }));
    return messages.length ? [{ sourceId: bot.name.toLowerCase(), title: bot.name, messages }] : [];
  });
}
