// @@@vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startAcpAdmissionFixture, stopAcpAdmissionFixture } from '../../support/acp-admission';

afterEach(stopAcpAdmissionFixture);

describe('native admission with real clock intervals', () => {
  it('waits for a durable receipt after 90 seconds of native compaction', async () => {
    const { sent, records, cell } = await startAcpAdmissionFixture('compaction');
    expect(await sent.admission).toMatchObject({ success: true });
    expect(await sent.completion).toMatchObject({ success: true });
    expect(records.filter(record => record.event === 'cancel')).toEqual([]);
    expect(cell.history().committed[0].items).toContainEqual(expect.objectContaining({ kind: 'message', role: 'user', text: 'body',
      _meta: expect.objectContaining({ guguNativeMessageId: 'persisted-user' }) }));
  });

  it('waits 90 seconds for a busy agent to take the prompt in, without cancelling its work', async () => {
    const { sent, records } = await startAcpAdmissionFixture('busy');
    expect(await sent.admission).toMatchObject({ success: true });
    expect(await sent.completion).toMatchObject({ success: true });
    expect(records.filter(record => record.event === 'cancel')).toEqual([]);
  });

});
