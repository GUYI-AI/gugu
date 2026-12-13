package app.gugu.chat;

import java.util.function.BooleanSupplier;

/** Don't touch notification APIs or storage grants on an unsupported Android version. */
final class GuguRecordingSyncApi {
    private GuguRecordingSyncApi() {}

    static boolean ifSupported(int sdk, BooleanSupplier check) {
        return sdk >= 30 && check.getAsBoolean();
    }
}
