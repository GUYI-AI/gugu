package app.gugu.chat;

import java.util.Locale;
import java.util.UUID;

/** Notification copy and stop identity contain only runtime facts, never task content. */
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

    /** A string resource: Android words it in the phone's language. */
    static int title(String hostStatus, boolean ready, Execution execution, int waitingTasks) {
        if (execution != null) {
            switch (execution.phase) {
                case "preparing": return R.string.phone_agent_preparing;
                case "model": return R.string.phone_agent_replying;
                case "tool": return R.string.phone_agent_using_tool;
                case "stopping": return R.string.phone_agent_stopping;
                default: return R.string.phone_agent_running;
            }
        }
        if ("failed".equals(hostStatus)) return R.string.phone_agent_failed;
        if ("stopped".equals(hostStatus)) return R.string.phone_agent_stopped;
        if (ready) return waitingTasks > 0 ? R.string.phone_agent_waiting : R.string.phone_agent_connected;
        return R.string.phone_agent_connecting;
    }

    /** A string resource; the waiting one takes how many agents wait. */
    static int detail(String hostStatus, boolean ready, Execution execution, int waitingTasks) {
        if (execution != null) return R.string.phone_agent_return_hint;
        if ("failed".equals(hostStatus)) return R.string.phone_agent_failed_hint;
        if ("stopped".equals(hostStatus)) return R.string.phone_agent_stopped_hint;
        if (ready && waitingTasks > 0) return R.string.phone_agent_waiting_hint;
        if (ready) return R.string.phone_agent_idle_hint;
        return R.string.phone_agent_status_hint;
    }

    private static boolean validId(String value) {
        if (value == null) return false;
        try { return UUID.fromString(value).toString().equalsIgnoreCase(value); }
        catch (IllegalArgumentException ignored) { return false; }
    }

    private static String canonical(String value) { return value.toLowerCase(Locale.ROOT); }
}
