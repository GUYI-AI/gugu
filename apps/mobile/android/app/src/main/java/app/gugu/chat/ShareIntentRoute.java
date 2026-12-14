package app.gugu.chat;

import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * @@@share-intent-owner - Who receives an intent that arrives while 咕咕 is running (MainActivity.onNewIntent).
 * A share (SEND, or VIEW content:// from "open with") belongs to GuguSharePlugin alone. The Capacitor bridge hands
 * every new intent to every plugin, and @capacitor/app reports any VIEW with data as an opened link, so a shared
 * file also reached the link handler, which could not read content:// and said so. The bridge gets a quiet stand-in.
 * Without a share receiver — the bridge never started (WebView startup failed and the activity shows its fallback
 * with Retry) — the intent goes to the bridge unchanged, which ignores it as before: no crash, and no promise that
 * the share was received.
 */
final class ShareIntentRoute {
    private ShareIntentRoute() {}

    /** True when the share receiver took the intent. */
    static <I> boolean deliver(I intent, boolean isShare, Consumer<I> share, Consumer<I> bridge, Supplier<I> quiet) {
        if (isShare && share != null) {
            bridge.accept(quiet.get());
            share.accept(intent);
            return true;
        }
        bridge.accept(intent);
        return false;
    }
}
