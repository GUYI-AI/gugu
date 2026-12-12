import { afterEach, describe, expect, it, vi } from 'vitest';

// The zone repo.ts builds each Cron with; croner itself stays real.
const zones = vi.hoisted(() => [] as Array<string | undefined>);
vi.mock('croner', async (importOriginal) => {
  const real = await importOriginal<typeof import('croner')>();
  class Cron extends real.Cron {
    constructor(pattern: string | Date, options?: { timezone?: string }) {
      zones.push(options?.timezone);
      super(pattern, options);
    }
  }
  return { ...real, Cron };
});
// repo.ts without the database: the run insert returns no row, so ensureNextCronRun only computes the times.
vi.mock('@main/db/client', () => ({ db: { all: () => [] } }));

const START = Intl.DateTimeFormat().resolvedOptions().timeZone;
const OWNER = START === 'Pacific/Kiritimati' ? 'Pacific/Niue' : 'Pacific/Kiritimati';

afterEach(async () => {
  (await import('@shared/core/automations/timezone')).setOwnerTimeZoneContext(null);
});

describe('default time zone of a stored cron trigger without tz', () => {
  it('is the zone the process started in, even when repo.ts loads after an owner time-zone context is applied', async () => {
    vi.resetModules();
    zones.length = 0;
    // Production order: main.ts loads the time-zone module statically (through server/owner-timezone.ts), applies
    // an inherited owner context in its body, and loads repo.ts only later, with the session bridge.
    const timezone = await import('@shared/core/automations/timezone');
    timezone.setOwnerTimeZoneContext({
      time_zone: OWNER, source_device_id: 'device-1', source_last_seen_at: null,
      read_at: new Date(0).toISOString(), status: 'device',
    });
    expect(timezone.getLocalTimeZone()).toBe(OWNER);
    const { ensureNextCronRun } = await import('./repo');

    await ensureNextCronRun(
      { id: 'automation-1', triggerConfig: { expr: '0 9 * * *' }, agentConfig: {} } as unknown as Parameters<typeof ensureNextCronRun>[0],
      new Date('2026-01-01T00:00:00Z'),
    );

    // The next run and its deadline.
    expect(zones).toEqual([START, START]);
  });
});
