package app.gugu.chat;

final class GuguRecordingStatus {
    private GuguRecordingStatus() {}

    static boolean matchesScope(String savedOwner, String savedEpoch, String owner, String epoch) {
        return !epoch.isEmpty() && savedOwner.equals(owner) && savedEpoch.equals(epoch);
    }

    static String visibleFailure(boolean directoryUnavailable, boolean incomplete, String fileFailure) {
        if (directoryUnavailable) return "recording_directory_unavailable";
        return incomplete ? "recording_pending_frame" : fileFailure;
    }
}
