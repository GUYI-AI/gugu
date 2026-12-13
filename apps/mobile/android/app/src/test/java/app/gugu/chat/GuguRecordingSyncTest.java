package app.gugu.chat;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class GuguRecordingSyncTest {
    @Test public void recordingSyncIsOnlyAvailableInLocalNonBetaDebugBuilds() {
        assertTrue(GuguRecordingSyncApi.supported(30, true, "local", "stable"));
        assertFalse(GuguRecordingSyncApi.supported(29, true, "local", "stable"));
        assertFalse(GuguRecordingSyncApi.supported(36, false, "local", "stable"));
        assertFalse(GuguRecordingSyncApi.supported(36, true, "published", "stable"));
        assertFalse(GuguRecordingSyncApi.supported(36, true, "local", "beta"));
        assertFalse(GuguRecordingSyncApi.supported(36, true, "published", "beta"));
        assertFalse(GuguRecordingSyncApi.supported(36, false, "published", "beta"));
    }

    @Test public void unsupportedAndroid24And25NeverQueriesProducerOrChannels() {
        for (int sdk : new int[] {24, 25}) {
            assertFalse(GuguRecordingSyncApi.ifSupported(sdk, () -> { throw new AssertionError("Called on unsupported Android"); }));
        }
    }

    @Test public void android30StillChecksForPermission() {
        assertFalse(GuguRecordingSyncApi.ifSupported(30, () -> false));
    }
    @Test public void directoryEventsCannotClearAnotherOwnerOrConsentEpoch() {
        assertTrue(GuguRecordingStatus.matchesScope("owner", "epoch", "owner", "epoch"));
        assertFalse(GuguRecordingStatus.matchesScope("owner", "epoch", "other", "epoch"));
        assertFalse(GuguRecordingStatus.matchesScope("owner", "epoch", "owner", "old"));
        assertFalse(GuguRecordingStatus.matchesScope("owner", "", "owner", ""));
    }

    @Test public void directoryRecoveryRevealsRatherThanClearsIndependentFileWarnings() {
        assertEquals("recording_directory_unavailable", GuguRecordingStatus.visibleFailure(true, true, "sync_failed"));
        assertEquals("recording_pending_frame", GuguRecordingStatus.visibleFailure(false, true, "sync_failed"));
        assertEquals("sync_failed", GuguRecordingStatus.visibleFailure(false, false, "sync_failed"));
        assertEquals("", GuguRecordingStatus.visibleFailure(false, false, ""));
    }
}
