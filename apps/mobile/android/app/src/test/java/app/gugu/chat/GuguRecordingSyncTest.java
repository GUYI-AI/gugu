package app.gugu.chat;

import static org.junit.Assert.assertFalse;

import org.junit.Test;

public final class GuguRecordingSyncTest {
    @Test public void unsupportedAndroid24And25NeverQueriesProducerOrChannels() {
        for (int sdk : new int[] {24, 25}) {
            assertFalse(GuguRecordingSyncApi.ifSupported(sdk, () -> { throw new AssertionError("Called on unsupported Android"); }));
        }
    }

    @Test public void android30StillChecksForPermission() {
        assertFalse(GuguRecordingSyncApi.ifSupported(30, () -> false));
    }
}
