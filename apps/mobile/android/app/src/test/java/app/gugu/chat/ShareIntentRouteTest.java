package app.gugu.chat;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

import static org.junit.Assert.*;

public class ShareIntentRouteTest {
    private final List<String> bridge = new ArrayList<>();
    private final List<String> share = new ArrayList<>();
    private final Consumer<String> toShare = share::add;

    @Test public void aShareReachesTheShareReceiverAloneAndTheBridgeGetsTheStandIn() {
        assertTrue(ShareIntentRoute.deliver("VIEW content://file", true, toShare, bridge::add, () -> "MAIN"));
        assertEquals(List.of("VIEW content://file"), share);
        assertEquals(List.of("MAIN"), bridge);
    }

    @Test public void anythingElseGoesToTheBridgeUnchanged() {
        assertFalse(ShareIntentRoute.deliver("VIEW gugu://link", false, toShare, bridge::add, () -> "MAIN"));
        assertEquals(List.of("VIEW gugu://link"), bridge);
        assertTrue(share.isEmpty());
    }

    /** WebView startup failed: no bridge, no share plugin. The activity keeps its Retry fallback instead of crashing. */
    @Test public void aShareWithoutAReceiverGoesToTheBridgeAsBefore() {
        for (String intent : new String[] { "VIEW content://file", "SEND", "SEND_MULTIPLE" }) {
            bridge.clear();
            assertFalse(ShareIntentRoute.deliver(intent, true, null, bridge::add, () -> "MAIN"));
            assertEquals(List.of(intent), bridge);
        }
    }
}
