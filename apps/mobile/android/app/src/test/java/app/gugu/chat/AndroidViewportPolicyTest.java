package app.gugu.chat;

import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class AndroidViewportPolicyTest {
    @Test
    public void modernGestureNavigationMayPassInsetsThroughSystemBars() {
        assertTrue(AndroidViewportPolicy.supportsCover(34, "140.0.0.0", 62, 0, 0, 62));
        assertTrue(AndroidViewportPolicy.supportsCover(36, "148.0.0.0", 62, 0, 0, 62));
    }

    @Test
    public void oldOrUnknownWebViewAndAndroidVersionsKeepNativePadding() {
        assertFalse(AndroidViewportPolicy.supportsCover(29, "148.0.0.0", 62, 0, 0, 62));
        assertFalse(AndroidViewportPolicy.supportsCover(36, "139.0.0.0", 62, 0, 0, 62));
        assertFalse(AndroidViewportPolicy.supportsCover(36, "unknown", 62, 0, 0, 62));
        assertFalse(AndroidViewportPolicy.supportsCover(36, null, 62, 0, 0, 62));
    }

    @Test
    public void buttonsAndAmbiguousInsetsKeepNativePadding() {
        assertFalse(AndroidViewportPolicy.supportsCover(36, "148.0.0.0", 62, 0, 62, 62));
        assertFalse(AndroidViewportPolicy.supportsCover(36, "148.0.0.0", 62, 62, 0, 62));
        assertFalse(AndroidViewportPolicy.supportsCover(36, "148.0.0.0", 62, 0, 0, 0));
        assertFalse(AndroidViewportPolicy.supportsCover(36, "148.0.0.0", 0, 0, 0, 62));
    }
}
