package app.gugu.chat;

/** Guarded by GuguOngoingNotification's monitor. A login, not just an account, owns wait updates. */
final class WaitOwner {
    private String owner;
    private String scope;

    boolean accepts(String tag, String token) {
        return tag.equals(owner) && token.equals(scope);
    }

    boolean change(String tag, String token, boolean active) {
        if (!active && !accepts(tag, token)) return false;
        owner = active ? tag : null;
        scope = active ? token : null;
        return true;
    }

    void clear(String tag, boolean keepWaitOwner) {
        if (!keepWaitOwner && tag.equals(owner)) owner = scope = null;
    }
}
