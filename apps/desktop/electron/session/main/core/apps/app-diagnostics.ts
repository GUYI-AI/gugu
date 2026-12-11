import { staticHints } from './app-check-source';
import { agentToolsOf, appProgramRegistry } from './app-programs';
import type { InstalledApp } from './apps-service';

/** `static`: read in the bundle's scripts, not seen running: always a hint. `program`: one of its programs did not start or list its tools. */
interface AppDiagnostic { kind: 'static' | 'program'; level: 'error' | 'hint'; message: string; source?: string }

/** An install reports a diagnosis, not child stderr or a line of the author's source. `probe`: its programs are started too. */
export async function appDiagnostics(installed: InstalledApp, probe: boolean): Promise<AppDiagnostic[]> {
  return [
    ...(probe ? await programDiagnostics(installed.manifest.id) : []),
    ...staticHints(installed.rootDir).map(({ source, message }): AppDiagnostic => ({ kind: 'static', level: 'hint', source, message })),
  ];
}

async function programDiagnostics(appId: string): Promise<AppDiagnostic[]> {
  if (appProgramRegistry.agentToolsRefusal(appId)) return [];
  const found: AppDiagnostic[] = [];
  const listed: Parameters<typeof agentToolsOf>[0][number][] = [];
  for (const program of appProgramRegistry.installed().filter(({ extensionId }) => extensionId === appId)) {
    try {
      listed.push({ program, tools: await appProgramRegistry.tools(program) });
    } catch {
      if (appProgramRegistry.agentToolsRefusal(appId)) return found;
      found.push({ kind: 'program', level: 'error', message: `program ${program.server}: did not start or list its tools` });
    }
  }
  if (agentToolsOf(listed).clashes.length > 0) found.push({ kind: 'program', level: 'error', message: 'App programs returned conflicting tool names' });
  return found;
}
