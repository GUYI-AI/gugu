package app.gugu.chat;

import java.util.Locale;
import java.util.UUID;

/** The running task the notification can stop: only runtime facts, never task content. */
final class PhoneAgentNotificationPolicy {
    static final class Execution {
        final String ownerId;
        final String hostNonce;
        final String sessionId;
        final String jobId;
        final String phase;

        private Execution(String ownerId, String hostNonce, String sessionId, String jobId, String phase) {
            this.ownerId = ownerId;
            this.hostNonce = hostNonce;
            this.sessionId = sessionId;
            this.jobId = jobId;
            this.phase = phase;
        }

        Execution stopping() { return new Execution(ownerId, hostNonce, sessionId, jobId, "stopping"); }
    }

    static Execution execution(String ownerId, String hostNonce, String sessionId, String jobId, String phase) {
        if (!validId(ownerId) || !validId(hostNonce) || !validId(sessionId) || !validId(jobId)) return null;
        if (!"preparing".equals(phase) && !"model".equals(phase) && !"tool".equals(phase) && !"stopping".equals(phase)) return null;
        return new Execution(canonical(ownerId), canonical(hostNonce), canonical(sessionId), canonical(jobId), phase);
    }

    static boolean canStop(Execution current, String ownerId, String hostNonce, String sessionId, String jobId) {
        return current != null && !"stopping".equals(current.phase)
            && current.ownerId.equals(ownerId) && current.hostNonce.equals(hostNonce)
            && current.sessionId.equals(sessionId) && current.jobId.equals(jobId);
    }

    private static boolean validId(String value) {
        if (value == null) return false;
        try { return UUID.fromString(value).toString().equalsIgnoreCase(value); }
        catch (IllegalArgumentException ignored) { return false; }
    }

    private static String canonical(String value) { return value.toLowerCase(Locale.ROOT); }
}
