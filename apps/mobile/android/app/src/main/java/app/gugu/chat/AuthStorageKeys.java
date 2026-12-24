package app.gugu.chat;

/** Native storage boundary: session retirement is never a generic remove operation. */
final class AuthStorageKeys {
    static boolean isTemporary(String key) {
        return "sb-main-code-verifier".equals(key) || "sb-main-oauth-pending".equals(key);
    }
    /** Another account's kept sign-in, one per account (the renderer's phone page sign-ins). */
    static boolean isSignIn(String key) {
        return key != null && key.matches("sb-signin-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    }
    static boolean isRemovable(String key) {
        return isTemporary(key) || isSignIn(key);
    }
    static boolean isAllowed(String key) {
        return "sb-main".equals(key) || isRemovable(key);
    }
    private AuthStorageKeys() {}
}
