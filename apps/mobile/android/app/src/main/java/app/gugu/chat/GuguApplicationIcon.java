package app.gugu.chat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GuguApplicationIcon")
public final class GuguApplicationIcon extends Plugin {
    @PluginMethod public void apply(PluginCall call) {
        Object id = call.getData().opt("id");
        if (!(id instanceof String)) {
            call.reject("Application icon id required");
            return;
        }
        try {
            if (LauncherIcons.apply(getContext(), (String) id)) {
                // Android associates dynamic shortcuts with the launcher activity.
                MainActivity activity = (MainActivity) getActivity();
                if (activity != null) StartupShortcuts.publish(activity, activity.startup().enabled());
            }
            call.resolve();
        } catch (RuntimeException failure) {
            call.reject("Could not apply application icon", failure);
        }
    }
}
