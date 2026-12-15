package app.gugu.chat;

/**
 * What the page is told of the keyboard, and when (@@@keyboard-told-to-page). Each report has a phase:
 * - "target": where the keyboard is going, with its duration and curve. The insets an IME animation starts with are
 *   already its end.
 * - "settled": the keyboard rests where it was going (told even when that is unchanged), or a change came without an
 *   animation (older systems, a floating IME) and is where it is.
 * - "interrupted": the last running animation ended away from its target. Android ends a cancelled animation through the
 *   same callback as a finished one (InsetsController.cancelAnimation), so only where it stopped tells them apart.
 * While an animation runs, the layouts it causes tell nothing.
 */
final class KeyboardReports {
    static final class Report {
        final boolean visible;
        final float inset;
        final long duration;
        final String easing;
        final String phase;

        Report(boolean visible, float inset, long duration, String easing, String phase) {
            this.visible = visible;
            this.inset = inset;
            this.duration = duration;
            this.easing = easing;
            this.phase = phase;
        }
    }

    private int running;
    private Boolean visible;
    private Float inset;
    private Boolean targetVisible;
    private Float targetInset;

    void prepare() {
        running++;
    }

    Report start(boolean visible, float inset, long duration, String easing) {
        targetVisible = visible;
        targetInset = inset;
        return report(false, visible, inset, duration, easing, "target");
    }

    Report end(boolean visible, float inset) {
        if (running == 0 || --running > 0) return null;
        boolean reached = targetVisible == null || (targetVisible == visible && targetInset == inset);
        targetVisible = null;
        targetInset = null;
        return report(true, visible, inset, 0, "linear", reached ? "settled" : "interrupted");
    }

    /** A layout without a running animation: older systems, a floating IME. */
    Report layout(boolean visible, float inset) {
        return running > 0 ? null : report(false, visible, inset, 0, "linear", "settled");
    }

    /** Resume tells the rest again; an animation the pause cut short never ends, so none is counted as running. */
    Report resume(boolean visible, float inset) {
        running = 0;
        targetVisible = null;
        targetInset = null;
        return report(true, visible, inset, 0, "linear", "settled");
    }

    void forget() {
        running = 0;
        targetVisible = null;
        targetInset = null;
        visible = null;
        inset = null;
    }

    private Report report(boolean force, boolean visible, float inset, long duration, String easing, String phase) {
        if (!force && this.visible != null && this.visible == visible && this.inset != null && this.inset == inset) return null;
        this.visible = visible;
        this.inset = inset;
        return new Report(visible, inset, duration, easing, phase);
    }
}
