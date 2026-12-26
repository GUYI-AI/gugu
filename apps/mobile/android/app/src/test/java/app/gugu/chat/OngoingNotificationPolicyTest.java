package app.gugu.chat;

import app.gugu.chat.OngoingNotificationPolicy.Agent;
import app.gugu.chat.OngoingNotificationPolicy.Reason;
import app.gugu.chat.OngoingNotificationPolicy.State;
import app.gugu.chat.OngoingNotificationPolicy.Watch;
import java.util.Arrays;
import org.junit.Test;
import static org.junit.Assert.*;

public class OngoingNotificationPolicyTest {
    private static final String ID = "13226587-813a-4e58-a023-dc419aeab890";

    private static Agent ready(int waiting) { return new Agent("ready", true, null, waiting, false); }
    private static Agent running(String phase) {
        return new Agent("ready", true, PhoneAgentNotificationPolicy.execution(ID, ID, ID, ID, phase), 0, false);
    }

    @Test public void oneLineCoversBothServicesAndSaysWhyItStays() {
        Watch watch = new Watch(2, true, false, null);
        assertEquals(State.STANDBY, OngoingNotificationPolicy.state(watch, ready(0)));
        assertEquals(Arrays.asList(Reason.MESSAGES, Reason.COMPUTERS, Reason.PHONE), OngoingNotificationPolicy.reasons(watch, ready(0)));
    }

    @Test public void eitherServiceAloneKeepsOnlyItsOwnReasons() {
        assertEquals(Arrays.asList(Reason.COMPUTERS), OngoingNotificationPolicy.reasons(new Watch(1, false, false, null), null));
        assertEquals(Arrays.asList(Reason.PHONE), OngoingNotificationPolicy.reasons(null, ready(0)));
        assertEquals(State.STANDBY, OngoingNotificationPolicy.state(null, ready(0)));
    }

    @Test public void whatNeedsThePersonOrIsHappeningComesBeforeStandingBy() {
        Watch calling = new Watch(1, false, true, "查日程");
        assertEquals(State.WAITING, OngoingNotificationPolicy.state(calling, ready(2)));
        assertEquals(State.ACTION, OngoingNotificationPolicy.state(calling, ready(0)));
        assertEquals(State.ACTION, OngoingNotificationPolicy.state(calling, null));
        assertEquals(State.REPLYING, OngoingNotificationPolicy.state(calling, running("model")));
        assertEquals(State.PREPARING, OngoingNotificationPolicy.state(null, running("preparing")));
        assertEquals(State.TOOL, OngoingNotificationPolicy.state(null, running("tool")));
        assertEquals(State.STOPPING, OngoingNotificationPolicy.state(null, running("stopping")));
    }

    @Test public void aBrokenConnectionNeverLooksLikeStandingByEvenWithAComputerWatched() {
        Watch watch = new Watch(1, false, false, null);
        assertEquals(State.FAILED, OngoingNotificationPolicy.state(watch, new Agent("failed", false, null, 0, false)));
        assertEquals(State.STOPPED, OngoingNotificationPolicy.state(watch, new Agent("stopped", false, null, 0, false)));
        assertEquals(State.CONNECTING, OngoingNotificationPolicy.state(watch, new Agent("starting", false, null, 0, false)));
    }
}
