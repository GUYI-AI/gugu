package app.gugu.chat;

import java.util.ArrayList;
import java.util.List;

/** What Gugu's one ongoing notification says, from the facts of the two foreground services behind it. */
final class OngoingNotificationPolicy {
    /** What the page asked to be kept alive for; present only while the keep-alive service runs. */
    static final class Watch {
        final int computers;
        final boolean messages;
        final boolean phone;
        /** The phone action an agent is running right now, in the App's words; null when none. */
        final String action;

        Watch(int computers, boolean messages, boolean phone, String action) {
            this.computers = computers;
            this.messages = messages;
            this.phone = phone;
            this.action = action == null || action.isEmpty() ? null : action;
        }
    }

    /** The agents running on this phone; present only while their host service runs. */
    static final class Agent {
        final String hostStatus;
        final boolean ready;
        final PhoneAgentNotificationPolicy.Execution execution;
        final int waiting;
        final boolean recording;

        Agent(String hostStatus, boolean ready, PhoneAgentNotificationPolicy.Execution execution, int waiting, boolean recording) {
            this.hostStatus = hostStatus;
            this.ready = ready;
            this.execution = execution;
            this.waiting = waiting;
            this.recording = recording;
        }
    }

    enum State { PREPARING, REPLYING, TOOL, RUNNING, STOPPING, WAITING, ACTION, FAILED, STOPPED, CONNECTING, STANDBY }

    /** Why Gugu stays in the background while nothing is going on. */
    enum Reason { MESSAGES, COMPUTERS, PHONE }

    /** One line can be said: what needs the person or is happening now comes before standing by. */
    static State state(Watch watch, Agent agent) {
        if (agent != null) {
            if (agent.execution != null) {
                switch (agent.execution.phase) {
                    case "preparing": return State.PREPARING;
                    case "model": return State.REPLYING;
                    case "tool": return State.TOOL;
                    case "stopping": return State.STOPPING;
                    default: return State.RUNNING;
                }
            }
            if (agent.ready && agent.waiting > 0) return State.WAITING;
        }
        if (watch != null && watch.action != null) return State.ACTION;
        if (agent == null) return State.STANDBY;
        if ("failed".equals(agent.hostStatus)) return State.FAILED;
        if ("stopped".equals(agent.hostStatus)) return State.STOPPED;
        return agent.ready ? State.STANDBY : State.CONNECTING;
    }

    static List<Reason> reasons(Watch watch, Agent agent) {
        List<Reason> reasons = new ArrayList<>();
        if (watch != null && watch.messages) reasons.add(Reason.MESSAGES);
        if (watch != null && watch.computers > 0) reasons.add(Reason.COMPUTERS);
        if (agent != null || (watch != null && watch.phone)) reasons.add(Reason.PHONE);
        return reasons;
    }
}
