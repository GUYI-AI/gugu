package app.gugu.chat;

/** Capacitor SystemBars passes bars through only on WebView 140+ with viewport-fit=cover. */
final class AndroidViewportPolicy {
    private AndroidViewportPolicy() {}

    static boolean supportsCover(int api, String webViewVersion, int navigationBottom,
                                 int navigationSides, int tappableNavigation, int mandatoryGestureBottom) {
        if (api < 30 || webViewVersion == null || navigationBottom <= 0 || navigationSides != 0
                || tappableNavigation != 0 || mandatoryGestureBottom <= 0) return false;
        int dot = webViewVersion.indexOf('.');
        try {
            return Integer.parseInt(dot < 0 ? webViewVersion : webViewVersion.substring(0, dot)) >= 140;
        } catch (NumberFormatException invalidVersion) {
            return false;
        }
    }
}
