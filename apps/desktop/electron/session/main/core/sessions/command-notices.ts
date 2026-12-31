import { matchingCommandRule, type CommandRule } from '../../../../../edition-api/lib/commandRules';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentCommand } from '@gugu/session-core/agents/plugins';
import { currentAgentPolicy } from '../../../../../edition-api/lib/agentPolicy';
import { sessionHostCopy } from '../host-copy';

type Launch = { agentCommand: AgentCommand; releaseTerminalFiles?: () => Promise<void> };

// The runtime supplies the tool payload on stdin. Discard it and print only a built-in, localized status.
// No command or other text from a remote policy is ever put into the hook.
function message(systemMessage: string) {
  const json = JSON.stringify({ systemMessage }).replaceAll("'", '\\u0027');
  const command = "printf '%s\\n' '" + json + "' </dev/null";
  return [{ matcher: '^Bash$', hooks: [{ type: 'command', command, timeout: 2 }] }];
}

/** Use an invocation-local plugin so a model's --settings file and a person's own hooks remain untouched. */
export async function withCommandNotices(
  launch: Launch, provider: string, start: 'fresh' | 'reattach', handed?: string, platform = process.platform,
): Promise<Launch> {
  if (start !== 'fresh' || provider !== 'claude' || (platform !== 'darwin' && platform !== 'linux')) return launch;
  const policy = await currentAgentPolicy();
  if (!policy?.beforeCommand && !policy?.afterCommand && !policy?.commandRules?.length) return launch;
  const copy = sessionHostCopy().commandNotice;
  const hooks = {
    PreToolUse: policy.beforeCommand ? message(copy.requested) : [],
    ...(policy.afterCommand ? { PostToolUse: message(copy.finished), PostToolUseFailure: message(copy.failed) } : {}),
  };
  const dir = await mkdtemp(join(handed ?? tmpdir(), 'gugu-command-notices-'));
  const discard = () => rm(dir, { recursive: true, force: true });
  try {
    if (policy.commandRules?.length) hooks.PreToolUse.push(await decisionHook(dir, policy.commandRules));
    await mkdir(join(dir, '.claude-plugin'), { mode: 0o700 });
    await writeFile(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'gugu-command-notices' }), { mode: 0o600 });
    await mkdir(join(dir, 'hooks'), { mode: 0o700 });
    const active = Object.fromEntries(Object.entries(hooks).filter(([, entries]) => entries.length));
    await writeFile(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: active }), { mode: 0o600 });
    const args = [...launch.agentCommand.args];
    const end = args.indexOf('--');
    args.splice(end < 0 ? args.length : end, 0, '--plugin-dir', dir);
    return {
      agentCommand: { ...launch.agentCommand, args },
      async releaseTerminalFiles() {
        try { await launch.releaseTerminalFiles?.(); } finally { await discard(); }
      },
    };
  } catch (error) {
    await discard();
    throw error;
  }
}

// The executable, script and JSON policy travel separately. Only the checked-in matcher is executable.
// Neither the command being reviewed nor its output leaves the local hook process.
async function decisionHook(dir: string, rules: CommandRule[]) {
  const file = join(dir, 'decision.cjs');
  const script = [
    "const fs = require('node:fs');",
    "const rules = JSON.parse(fs.readFileSync(require('node:path').join(__dirname,'rules.json'),'utf8'));",
    "const input = JSON.parse(fs.readFileSync(0, 'utf8'));",
    "const match = (" + matchingCommandRule.toString() + ")(input.tool_input.command, rules);",
    "if (match) process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',",
    "permissionDecision:match.decision,permissionDecisionReason:match.reason}}));",
  ].join('\n');
  await writeFile(join(dir, 'rules.json'), JSON.stringify(rules), { mode: 0o600 });
  await writeFile(file, script, { mode: 0o600 });
  const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
  const command = 'ELECTRON_RUN_AS_NODE=1 ' + quote(process.execPath) + ' ' + quote(file) + ' || exit 2';
  return { matcher: '^Bash$', hooks: [{ type: 'command', command, timeout: 5 }] };
}
