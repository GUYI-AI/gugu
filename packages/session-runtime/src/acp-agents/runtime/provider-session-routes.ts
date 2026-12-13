import type { NormalizedEvent } from '@gugu/session-core/acp';
import type { AcpConnectionContext } from '../connection/source';
import type { SessionRecord } from './session-manager-record';

type Process = AcpConnectionContext['process'];
type Report = { id: string; event: NormalizedEvent };
// A stalled opening must not keep an unbounded list, even across different reported IDs.
const MAX_OPENING_REPORTS = 256;

export class ProviderSessionRoutes {
  // Each conversation owns its adapter. Neither a reused process key nor a native
  // ID seen in a notification identifies the owner of a different process.
  private readonly active = new WeakMap<Process, SessionRecord>();
  private readonly opening = new WeakMap<Process, Report[] | null>();

  beginOpening({ process }: AcpConnectionContext): void {
    this.active.delete(process);
    this.opening.set(process, []);
  }

  endOpening({ process }: AcpConnectionContext): void {
    this.opening.delete(process);
  }

  holdConfig({ process }: AcpConnectionContext, id: string, event: NormalizedEvent): boolean {
    const pending = this.opening.get(process);
    if (pending === undefined || (event.kind !== 'config' && event.kind !== 'modes_state' && event.kind !== 'mode_selected')) return false;
    // On overflow release the data immediately and fail on binding; never use a partial table.
    if (pending?.length === MAX_OPENING_REPORTS) this.opening.set(process, null);
    else pending?.push({ id, event });
    return true;
  }

  registerOpening(connection: AcpConnectionContext, id: string, record: SessionRecord): void {
    const pending = this.opening.get(connection.process);
    this.endOpening(connection);
    if (pending === null) throw new Error('Too many configuration reports before session registration');
    record.cell.setAcpSessionId(id);
    this.active.set(connection.process, record);
    for (const report of pending ?? []) if (report.id === id) record.cell.push(report.event);
  }

  resolve({ process }: AcpConnectionContext, id: string): SessionRecord | undefined {
    const record = this.active.get(process);
    if (record && (record.cell.acpSessionId === id || record.childProviderSessionIds.has(id))) return record;
    return undefined;
  }

  unregister({ process }: AcpConnectionContext): void {
    this.active.delete(process);
    this.opening.delete(process);
  }
}
