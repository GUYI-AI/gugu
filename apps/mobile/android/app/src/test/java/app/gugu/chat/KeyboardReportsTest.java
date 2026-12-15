package app.gugu.chat;

import org.junit.Test;
import static org.junit.Assert.*;

public class KeyboardReportsTest {
    private static void is(KeyboardReports.Report report, String phase, float inset, long duration) {
        assertNotNull(report);
        assertEquals(phase, report.phase);
        assertEquals(inset, report.inset, 0);
        assertEquals(duration, report.duration);
    }

    @Test public void aKeyboardThatReachesItsTargetIsToldSettledEvenWhenNothingChanged() {
        KeyboardReports reports = new KeyboardReports();
        is(reports.layout(false, 0), "settled", 0, 0);
        reports.prepare();
        is(reports.start(true, 296, 250, "linear(0, 1)"), "target", 296, 250);
        assertNull(reports.layout(true, 296));
        is(reports.end(true, 296), "settled", 296, 0);
    }

    @Test public void oneAnimationCutShortEndsInterruptedWhereItStopped() {
        KeyboardReports reports = new KeyboardReports();
        reports.layout(false, 0);
        reports.prepare();
        reports.start(true, 296, 250, "linear");
        is(reports.end(true, 128), "interrupted", 128, 0);
        // A rest after it is told again, though the inset did not change.
        assertNull(reports.layout(true, 128));
        is(reports.resume(true, 128), "settled", 128, 0);
    }

    @Test public void overlappingAnimationsAreToldOnceTheLastOneEnds() {
        KeyboardReports reports = new KeyboardReports();
        reports.prepare();
        reports.start(true, 296, 250, "linear");
        reports.prepare();
        is(reports.start(false, 0, 200, "linear"), "target", 0, 200);
        assertNull(reports.end(false, 0));
        is(reports.end(false, 0), "settled", 0, 0);
        assertNull(reports.end(false, 0));
    }

    @Test public void aTargetThatComesAfterTheLastEndStartsANewMove() {
        KeyboardReports reports = new KeyboardReports();
        reports.prepare();
        reports.start(true, 296, 250, "linear");
        is(reports.end(true, 296), "settled", 296, 0);
        reports.prepare();
        is(reports.start(true, 320, 120, "linear"), "target", 320, 120);
        is(reports.end(true, 320), "settled", 320, 0);
    }

    @Test public void aChangeWithoutAnAnimationIsToldOnceAndSettled() {
        KeyboardReports reports = new KeyboardReports();
        is(reports.layout(true, 180), "settled", 180, 0);
        assertNull(reports.layout(true, 180));
        is(reports.layout(false, 0), "settled", 0, 0);
    }

    @Test public void aPauseThatCutsAnAnimationShortDoesNotSilenceLaterLayouts() {
        KeyboardReports reports = new KeyboardReports();
        reports.prepare();
        reports.start(true, 296, 250, "linear");
        is(reports.resume(false, 0), "settled", 0, 0);
        is(reports.layout(true, 180), "settled", 180, 0);
    }
}
