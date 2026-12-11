import path from 'node:path';
import type { AppCheckReport } from '@shared/extensions/extension-check';
import { readAppSkills } from '../session-extension-services';
import { staticHints } from './app-check-source';
import { agentToolsOf, appProgramRegistry, programFailureReason } from './app-programs';
import type { InstalledApp } from './apps-service';

type Diagnostics = Pick<AppCheckReport, 'errors' | 'tools'>;

/** An install reports a diagnosis, not child stderr or a line of the author's source. */
export async function appendAppDiagnostics(
  report: Diagnostics, installed: InstalledApp, mode: 'check' | 'install' | 'static-only' = 'check',
): Promise<void> {
  if (mode !== 'static-only') await appendProgramDiagnostics(report, installed.manifest.id, mode);
  const skills = installed.manifest.contributes.skills;
  // The existing installation reply already reports unreadable skills. Keep the older page report intact.
  if (skills && mode === 'check') {
    readAppSkills(installed.manifest.id, path.join(installed.rootDir, skills), (message) =>
      report.errors.push({ kind: 'skill', level: 'error', message }));
  }
  for (const { source, message, line } of staticHints(installed.rootDir, mode !== 'check')) {
    report.errors.push({ kind: 'static', level: 'hint', source, message, ...(mode === 'check' ? { line } : {}) });
  }
}

async function appendProgramDiagnostics(report: Diagnostics, appId: string, mode: 'check' | 'install'): Promise<void> {
  if (mode === 'install' && appProgramRegistry.agentToolsRefusal(appId)) return;
  const programs = appProgramRegistry.installed().filter((program) => program.extensionId === appId);
  const listed: { program: (typeof programs)[number]; tools: Awaited<ReturnType<typeof appProgramRegistry.tools>> }[] = [];
  for (const program of programs) {
    try {
      listed.push({ program, tools: await appProgramRegistry.tools(program) });
    } catch (error) {
      if (mode === 'install' && appProgramRegistry.agentToolsRefusal(appId)) return;
      const why = mode === 'check' ? programFailureReason(program, error) : 'did not start or list its tools';
      report.errors.push({ kind: 'program', level: 'error', message: `program ${program.server}: ${why}` });
    }
  }
  const { tools, clashes } = agentToolsOf(listed);
  if (mode === 'check') {
    if (programs.length > 0) report.tools = tools.map((tool) => tool.name);
    report.errors.push(...clashes.map(({ why }) => ({ kind: 'program' as const, level: 'error' as const, message: why })));
  } else if (clashes.length > 0) {
    report.errors.push({ kind: 'program', level: 'error', message: 'App programs returned conflicting tool names' });
  }
}
