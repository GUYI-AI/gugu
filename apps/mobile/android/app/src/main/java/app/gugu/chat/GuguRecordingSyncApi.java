package app.gugu.chat;

import java.util.function.BooleanSupplier;

/** Don't touch notification APIs or storage grants on an unsupported Android version. */
final class GuguRecordingSyncApi {
    private GuguRecordingSyncApi() {}

    // Debug APKs can also be built for the beta channel. Only local development may offer setup.
    static boolean supported(int sdk, boolean debug, String distribution, String channel) {
        return ifSupported(sdk, () -> debug && "local".equals(distribution) && "stable".equals(channel));
    }

    static boolean ifSupported(int sdk, BooleanSupplier check) {
        return sdk >= 30 && check.getAsBoolean();
    }
}
