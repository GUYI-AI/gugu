package app.gugu.chat;

import static org.junit.Assert.*;
import org.junit.Test;

public class WaitOwnerTest {
    @Test public void permissionRestoredAcceptsNewWaitWithoutRebinding() {
        WaitOwner owner = new WaitOwner();
        owner.change("A", "same-login", true);
        owner.clear("A", true);
        assertTrue(owner.accepts("A", "same-login"));
        owner.clear("A", false);
        assertFalse(owner.accepts("A", "same-login"));
    }

    @Test public void switchingRejectsEarlierUpdatesAndCleanup() {
        WaitOwner owner = new WaitOwner();
        owner.change("A", "first", true);
        owner.change("B", "second", true);
        assertFalse(owner.accepts("A", "first"));
        assertFalse(owner.change("A", "first", false));
        owner.clear("A", false);
        assertTrue(owner.accepts("B", "second"));
    }

    @Test public void sameAccountNewLoginGetsItsOwnLifetime() {
        WaitOwner owner = new WaitOwner();
        owner.change("A", "first", true);
        owner.change("A", "first", false);
        assertFalse(owner.accepts("A", "first"));
        owner.change("A", "second", true);
        assertFalse(owner.change("A", "first", false));
        assertFalse(owner.accepts("A", "first"));
        assertTrue(owner.accepts("A", "second"));
        owner.clear("A", false);
        assertFalse(owner.accepts("A", "second"));
    }
}
